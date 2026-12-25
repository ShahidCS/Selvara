/* Controls API stubs. In mock mode (default) each function performs the in-memory DATA mutation the prototype did and
 * returns the result; the caller then does wsLog / toast / bumpData. In http mode it would call the (not yet existing) API. */
import { DATA, FW_SHORT, mappedFws, testsForControl } from "@/lib/data";
import { nowStamp, csvCell } from "@/lib/format";
import { wsLog } from "@/lib/audit";
import { getActor, SodError } from "@/lib/sod";
import { controlTitleBlock } from "@/lib/rulesWs";
import { approve as engineApprove, getApproval, reject as engineReject, requestApproval, whyCannotApprove as engineWhy } from "@/lib/approvals";
import { guard, iAm, isoDay, parseIso, reasonText, selfReason } from "@/lib/grcSod";
import { viaApi } from "@/services/http";
import { demoExportGate } from "@/services/exports";
import { wsPost } from "@/services/ws";
import { assertNotFrozen, scoped } from "@/services/audits";
import { attestBlock, INTEGRATION_DEACTIVATE_BLOCK, isIntegrationTest, decideExceptionBlock, exceptionStateOf, independentEvidence, manageControlsBlock, passEvidenceBlock, requestExceptionBlock, runTestsBlock, setStatusBlock, statusFromTests, ticketBlock } from "@/lib/rulesWs";
import { API_ON } from "@/lib/rbac";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const CONTROL_DOMAINS = ["Governance", "Identity & Access", "Operations", "Cryptography", "Network", "Logging", "Business Continuity", "Third Party", "Privacy", "AI"];
let TESTSEQ = 6; // source: let TESTSEQ=6

/** Production: the same change on the server (path under /api/ws), then the workspace reloads. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);
/** Production: an export is built from the loaded data, as here, and recorded in the company's audit log by the server. */
const logged = <T,>(make: () => T, action: string, target: string) => async () => { const out = make(); await wsPost("/ws/exports", { action, target }); return out; };
/** WS3: the demonstration build applies the Controls export permission to these documents too, as the server does (POST ws/exports). */
const gated = <T,>(make: () => T) => () => { demoExportGate("controls", null); return make(); };
const csv = (head: string[], rows: unknown[][]) =>
  [head.join(",")].concat(rows.map((r) => r.map(csvCell).join(","))).join("\n");

export const CONTROL_STATUSES = ["Pass", "Needs evidence", "Fail"];
export interface ControlException { id: string; requestedBy: string; at: string; reason: string; compensating: string; expires: string; approvalId: string; expiryLogged?: boolean }
const need = (id: string) => { const c = DATA.controls.find((x) => x.id === id); if (!c) throw new SodError("Control not found."); return c; };
const today = () => isoDay();

/* ---------- reasons (null = allowed); services guard() the same functions the UI uses to disable buttons ---------- */
export const whyCannotManage = (): string | null => manageControlsBlock(getActor().base);
export const whyCannotRunTests = (): string | null => runTestsBlock(getActor().base);
export const whyCannotAttest = (c: any): string | null => attestBlock(getActor().base, iAm(c.owner), c.owner);
/** Controls with linked automated tests take their status from the tests; a manual override is blocked (use an exception/waiver). */
export const whyCannotSetStatus = (c: any): string | null => setStatusBlock(getActor().base, iAm(c.owner), c.owner, testsForControl(c.id).length);
/** GAP-091: evidence linked to the control and accepted by someone other than its owner (what a manual Pass needs; the server checks the same). */
export const passEvidence = (c: any): any[] => independentEvidence((DATA.evidence || []) as any[], c.id, (e) => !!e.review?.by && e.review.by === c.owner);
/** Why this status cannot be set by hand (null when it can): the general rule, then Pass without independent evidence. */
export const whyCannotSetStatusTo = (c: any, status: string): string | null => whyCannotSetStatus(c) || passEvidenceBlock(status, passEvidence(c).length);
export const whyCannotRequestException = (): string | null => requestExceptionBlock(getActor().base);
export function exceptionState(x: ControlException): "Pending" | "Active" | "Expired" | "Rejected" {
  const a = getApproval(x.approvalId);
  return exceptionStateOf(a?.status, x.expires, today());
}
export const exceptionsOf = (c: any): ControlException[] => c.exceptions || [];
export function whyCannotDecideException(c: any, x: ControlException): string | null {
  const a = getApproval(x.approvalId);
  return decideExceptionBlock(exceptionState(x), getActor().base, !!selfReason("", x.requestedBy, c.owner)) || (a ? engineWhy(a) : "Approval record not found.");
}
/** Audit the expiry of waivers once (call from event handlers, never from render). */
export function sweepExceptions(): void {
  DATA.controls.forEach((c) => exceptionsOf(c).forEach((x) => {
    if (!x.expiryLogged && exceptionState(x) === "Expired" && getApproval(x.approvalId)?.status === "Approved") { x.expiryLogged = true; wsLog("control.exception.expired", `${c.id} ${x.id} expired ${x.expires}`, "Control"); }
  }));
}
/** Status derived from automated tests: any failure => Fail; all passing => Pass; otherwise Needs evidence. */
function followTests(c: any): void {
  const ts = testsForControl(c.id); if (!ts.length) return;
  const next = statusFromTests(ts.map((t) => t.result)) as string;
  if (c.status !== next) { const from = c.status; c.status = next; wsLog("control.status.followed-tests", `${c.id}: ${from} → ${next} (automated tests)`, "Control"); }
}

export function createControl(input: { title: string; domain: string; owner: string; ownerId?: string }) {
  return viaApi(() => {
    guard(whyCannotManage()); guard(controlTitleBlock(input.title));
    const pre = (input.domain.match(/[A-Z]/g) || ["C"]).slice(0, 3).join("");
    const id = pre + "-" + (DATA.controls.filter((c) => c.id.startsWith(pre)).length + 1);
    DATA.controls.push({ id, title: input.title, domain: CONTROL_DOMAINS.includes(input.domain) ? input.domain : CONTROL_DOMAINS[0], owner: input.owner || getActor().name, status: "Needs evidence", map: {}, custom: true });
    return { id };
  }, () => post<{ id: string }>("/controls", input));
}
/** Attestation is always made by the signed-in control owner (the attester name cannot be typed). */
export function attestControl(id: string, note: string) {
  return viaApi(() => {
    const c = need(id); guard(whyCannotAttest(c)); assertNotFrozen("control", id, "control attestation");
    const n = reasonText(note, 1, "A statement");
    c.attestation = { by: getActor().name, at: nowStamp().slice(0, 10), note: n };
    wsLog("control.attested", `${c.id} by ${c.attestation.by}`, "Control");
    return c.attestation as { by: string; at: string; note: string };
  }, () => post<{ by: string; at: string; note: string }>(`/controls/${encodeURIComponent(id)}/attestation`, { note }));
}
/** Manual status change: only for controls WITHOUT automated tests, only by the control owner, with a reason. */
export function setControlStatus(id: string, status: string, reason: string) {
  return viaApi(() => {
    const c = need(id); guard(whyCannotSetStatus(c)); assertNotFrozen("control", id, "control status");
    if (!CONTROL_STATUSES.includes(status)) throw new SodError("Unknown status.");
    const r = reasonText(reason, 10, "A reason");
    const backing = status === "Pass" ? passEvidence(c) : []; guard(passEvidenceBlock(status, backing.length));
    const from = c.status; c.status = status;
    const on = backing.length ? `; evidence ${backing.slice(0, 5).map((e) => `${e.id} accepted by ${e.review.by}`).join(", ")}` : "";
    wsLog("control.status.changed", `${c.id}: ${from} → ${status} by ${getActor().name}: ${r}${on}`, "Control");
    return true;
  }, () => post<boolean>(`/controls/${encodeURIComponent(id)}/status`, { status, reason }));
}
/** Exception / waiver: needs an approver other than the requester (and the control owner), an expiry <= 12 months and a compensating-control note. */
export function requestException(id: string, input: { reason: string; expires: string; compensating: string }) {
  return viaApi(() => {
    const c = need(id); guard(whyCannotRequestException()); assertNotFrozen("control", id, "control exceptions");
    const reason = reasonText(input.reason, 10, "A reason"), comp = reasonText(input.compensating, 20, "A compensating-control note");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expires) || Number.isNaN(parseIso(input.expires).getTime())) throw new SodError("Enter a valid expiry date.");
    if (input.expires <= today()) throw new SodError("The expiry must be in the future.");
    if (parseIso(input.expires).getTime() > Date.now() + 366 * 86400_000) throw new SodError("An exception can last at most 12 months.");
    const me = getActor();
    const a = requestApproval({ kind: "control.exception", title: `Exception for ${c.id} ${c.title}`, subject: c.id, payload: { controlId: c.id, expires: input.expires }, needs: 1, approverRoles: ["admin", "owner"], forbid: [c.owner], ttlHours: 24 * 14 });
    (c.exceptions ||= []).push({ id: a.id, requestedBy: me.name, at: today(), reason, compensating: comp, expires: input.expires, approvalId: a.id } as ControlException);
    wsLog("control.exception.requested", `${c.id} ${a.id} until ${input.expires} by ${me.name}`, "Control");
    return a.id;
  }, () => post<string>(`/controls/${encodeURIComponent(id)}/exceptions`, input));
}
export function decideException(id: string, exId: string, decision: "approve" | "reject", reason: string) {
  return viaApi(() => {
    const c = need(id); const x = exceptionsOf(c).find((e) => e.id === exId); if (!x) throw new SodError("Exception not found.");
    guard(whyCannotDecideException(c, x));
    if (decision === "approve") assertNotFrozen("control", id, "exception approval");
    if (decision === "approve") engineApprove(x.approvalId, reason); else { reasonText(reason, 10, "A reason"); engineReject(x.approvalId, reason); }
    wsLog("control.exception." + (decision === "approve" ? "approved" : "rejected"), `${c.id} ${x.id} by ${getActor().name} (requester ${x.requestedBy}), expires ${x.expires}`, "Control");
    return true;
  }, () => post<boolean>(`/controls/${encodeURIComponent(id)}/exceptions/${encodeURIComponent(exId)}`, { decision, reason }));
}
export function addMapping(id: string, fw: string, ref: string) {
  return viaApi(() => {
    const c = need(id); guard(whyCannotManage()); assertNotFrozen("control", id, "control mappings");
    c.map = c.map || {};
    c.map[fw] = (c.map[fw] || []).concat(ref);
    return c.map;
  }, () => post<Record<string, string[]>>(`/controls/${encodeURIComponent(id)}/mappings`, { fw, ref }));
}
/** Tickets need a ticketing integration; production has none connected yet (the demonstration simulates one). */
export const whyCannotTicket = (): string | null => (API_ON ? "No ticketing integration is connected yet." : ticketBlock(getActor().base));
export function createTicket(id: string) {
  return viaApi(() => (guard(whyCannotTicket()), { key: "SEC-" + (1000 + Math.floor(Math.random() * 9000)) }),
    () => post<{ key: string }>(`/controls/${encodeURIComponent(id)}/ticket`, {}));
}
export function createTest(input: { name: string; source: string; control: string; logic: string }) {
  return viaApi(() => {
    guard(whyCannotManage());
    const id = "TST-" + String(++TESTSEQ).padStart(2, "0");
    DATA.tests.push({ id, name: input.name, source: input.source || "Custom", controls: [input.control], logic: input.logic || "Custom condition", result: "Needs data", cadence: "On demand", last: "Not yet run", items: [] });
    return { id };
  }, () => post<{ id: string }>("/tests", input));
}
export function runTest(id: string) {
  return viaApi(() => {
    guard(whyCannotRunTests()); const t = DATA.tests.find((x) => x.id === id)!; t.evaluated = nowStamp(); // GAP-006: never re-stamps the result's time
    t.controls.forEach((cid: string) => { const c = DATA.controls.find((x) => x.id === cid); if (c) followTests(c); });
    return t;
  }, () => post<any>(`/tests/${encodeURIComponent(id)}/run`, {}));
}
export function deactivateTest(id: string) {
  return viaApi(() => { guard(whyCannotManage(), isIntegrationTest(id) ? INTEGRATION_DEACTIVATE_BLOCK : null); DATA.tests = DATA.tests.filter((x) => x.id !== id); return true; }, () => post<boolean>(`/tests/${encodeURIComponent(id)}/deactivate`, {}));
}
export function syncAllTests() {
  return viaApi(() => {
    guard(whyCannotRunTests()); DATA.tests.forEach((t) => { if (!isIntegrationTest(t.id)) t.evaluated = nowStamp(); }); // GAP-006: as the server
    DATA.controls.forEach(followTests);
    return DATA.tests.length;
  }, () => post<number>("/tests/sync", {}));
}

/* exports: return file text (mock builds it from DATA) */
/** BP-006: the list of controls. The Statement of Applicability is a report (Reports), built from the requirements. The audit action keeps its
 *  earlier name, so past entries read the same. */
export function exportControlList() {
  return viaApi(gated(() => csv(["Doc", "Control", "Title", "Domain", "Owner", "Status", "Frameworks"],
    scoped("controls", DATA.controls).map((c) => ["Control list", c.id, c.title, c.domain, c.owner, c.status, mappedFws(c).map((k) => FW_SHORT[k] || k).join("|")]))),
  logged(() => csv(["Doc", "Control", "Title", "Domain", "Owner", "Status", "Frameworks"],
    scoped("controls", DATA.controls).map((c) => ["Control list", c.id, c.title, c.domain, c.owner, c.status, mappedFws(c).map((k) => FW_SHORT[k] || k).join("|")])), "controls.soa.exported", `${DATA.controls.length} controls`));
}
/** The cross-framework matrix as shown: one row per control mapped to a chosen catalogue, the requirement codes per catalogue. */
export function exportMatrix(fws: string[]) {
  const build = () => csv(["Control", "Title", "Domain", "Status", ...fws.map((f) => FW_SHORT[f] || f)],
    scoped("controls", DATA.controls).filter((c) => fws.some((f) => ((c.map || {})[f] || []).length))
      .map((c) => [c.id, c.title, c.domain, c.status, ...fws.map((f) => ((c.map || {})[f] || []).join("|"))]));
  return viaApi(gated(build), logged(build, "controls.matrix.exported", `${fws.length} catalogues`));
}
function workpaper(id: string) {
    const c = DATA.controls.find((x) => x.id === id)!;
    const tests = testsForControl(c.id);
    return `LOCKED WORKPAPER — ${c.id} ${c.title}\nDomain: ${c.domain}\nOwner: ${c.owner}\nStatus: ${c.status}\nMappings: ${mappedFws(c).map((k) => (FW_SHORT[k] || k) + " " + c.map[k].join("/")).join("; ")}\nAttestation: ${c.attestation ? c.attestation.by + " on " + c.attestation.at : "none"}\nTests:\n${tests.map((t) => " - " + t.id + " " + t.name + " [" + t.result + "]").join("\n") || " none"}\n\nDraft workpaper for audit support. Requires reviewer sign-off.`;
}
export function exportWorkpaper(id: string) {
  return viaApi(gated(() => workpaper(id)), logged(() => workpaper(id), "control.workpaper.exported", id));
}

/* ---------- production only (the server keeps these records; the demonstration has no equivalent or simulates it) ---------- */
export const withdrawException = (id: string, exId: string) => post<boolean>(`/controls/${encodeURIComponent(id)}/exceptions/${encodeURIComponent(exId)}`, { decision: "withdraw" });
/** Asks the control's owner for evidence: an in-app notice to them, recorded in the audit log. */
export const setControlOwner = (id: string, ownerId: string) => post<void>(`/controls/${encodeURIComponent(id)}/owner`, { ownerId });
/** WS3: the demonstration build's owner change for one control (the Controls list's bulk "Assign owner"), with the server's rules: admins and
 *  owners only, never yourself, the control under a frozen engagement population refused. Production runs POST ws/bulk/controls.owner. */
export function assignControlOwnerDemo(id: string, owner: string) {
  guard(whyCannotManage());
  const c = DATA.controls.find((x: any) => x.id === id); if (!c) throw new SodError("Control not found.");
  assertNotFrozen("control", id, "owner change");
  if (iAm(owner)) throw new SodError("Segregation of duties: you cannot make yourself the owner of a control. Ask another admin or owner to assign it to you.");
  if (c.owner === owner) return;
  const from = c.owner; c.owner = owner;
  wsLog("control.owner.changed", `${id}: ${from} → ${owner}`, "Control");
}
/** Adopts controls from the shared library, owned by a member. */
export const adoptControls = (ids: string[], ownerId: string) => post<{ added: string[] }>("/controls/adopt", { ids, ownerId });
/** A manual test's result, recorded by the person who checked (with a note on what they checked). */
export const recordTestResult = (id: string, result: string, note: string, extra: { evidenceId?: string; population?: number; sample?: number } = {}) =>
  post<{ pending: boolean }>(`/tests/${encodeURIComponent(id)}/result`, { result, note, ...extra });
/** Phase 4c: a second person confirms or returns a Pass waiting for sign-off. */
export const signOffTest = (id: string, decision: "confirm" | "return", note: string) => post<boolean>(`/tests/${encodeURIComponent(id)}/signoff`, { decision, note });
/** Phase 4c: how often a manual test is due. */
export const setTestFrequency = (id: string, frequency: string) => post<{ nextDue: string | null }>(`/tests/${encodeURIComponent(id)}/frequency`, { frequency });
