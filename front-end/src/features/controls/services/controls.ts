/* Controls API stubs. In mock mode (default) each function performs the in-memory DATA mutation the prototype did and
 * returns the result; the caller then does wsLog / toast / bumpData. In http mode it would call the (not yet existing) API. */
import { DATA, FW_ID, FW_SHORT, refreshFrameworkCounts, reqTitle, testsForControl } from "@/lib/data";
import { nowStamp } from "@/lib/format";
import { wsLog } from "@/lib/audit";
import { getActor, SodError } from "@/lib/sod";
import { controlTitleBlock } from "@/lib/rulesWs";
import { getApproval, pendingFor, requestApproval, sweepExpired, withdraw as engineWithdraw } from "@/lib/approvals";
import { approve as engineApprove, reject as engineReject } from "@/lib/approverReason";
import { decisionWhy } from "@/lib/decisionWhy";
import { guard, iAm, isoDay, parseIso, reasonText, selfReason } from "@/lib/grcSod";
import { NO_EXCEPTION_DECIDER } from "@/lib/requestPath";
import { apiFetch, viaApi } from "@/services/http";
import { assertDeciders } from "@/services/deciders";
import { exceptionForAuditor } from "@/lib/engagementWork";
import { exportDocument } from "@/services/exports";
import { controlListFile, matrixFile, workpaperFile } from "@/lib/reportDocs";
import { wsPost } from "@/services/ws";
import { assertNotFrozen, frozenReason, scoped } from "@/services/audits";
import { backingLost, tellOwners } from "@/services/evidenceBacking";
import { notifyDemo } from "@/lib/demoNotices";
import { reqCtrl, toggleReqControl, touchFw } from "@/lib/frameworks";
import { archiveControlBlock, archivedControlBlock, CONTROL_ARCHIVE_REASON, CONTROL_DELETE_REASON, CONTROL_RESTORE, CONTROL_RESTORE_REASON, CONTROL_RESTORE_TTL_H, controlOwnerGainedText, controlOwnerLostText, controlsFailedAdminText, controlsFailedText, controlsUnbackedAdminText, controlsUnbackedText, controlRestoredText, LAST_CHECK, controlUseText, deleteControlBlock, withFile, type ControlUse, attestBlock, INTEGRATION_DEACTIVATE_BLOCK, isIntegrationTest, decideExceptionBlock, exceptionStateOf, independentEvidence, manageControlsBlock, passEvidenceBlock, requestExceptionBlock, runTestsBlock, setStatusBlock, statusFromTests, TEST_ARCHIVED_BLOCK, testSignoffBlock, ticketBlock } from "@/lib/rulesWs";
import { API_ON } from "@/lib/rbac";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const CONTROL_DOMAINS = ["Governance", "Identity & Access", "Operations", "Cryptography", "Network", "Logging", "Business Continuity", "Third Party", "Privacy", "AI"];
let TESTSEQ = 6; // source: let TESTSEQ=6

/** Production: the same change on the server (path under /api/ws), then the workspace reloads. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);

export const CONTROL_STATUSES = ["Pass", "Needs evidence", "Fail"];
export interface ControlException { id: string; requestedBy: string; at: string; reason: string; compensating: string; expires: string; approvalId: string; expiryLogged?: boolean; /** absent on one decided before it was kept */ decidedBy?: string; decidedReason?: string }
const need = (id: string) => { const c = DATA.controls.find((x) => x.id === id); if (!c && DATA.archivedControls.some((x) => x.id === id)) guard(archivedControlBlock({ id, archived: true })); if (!c) throw new SodError("Control not found."); return c; };
const today = () => isoDay();

/* ---------- reasons (null = allowed); services guard() the same functions the UI uses to disable buttons ---------- */
export const whyCannotManage = (): string | null => manageControlsBlock(getActor().base);
/** Why this person may neither sign off nor return the Pass waiting on a test (the server's own rule, testSignoffBlock), or null. */
export const whyCannotSignOff = (t: any): string | null => testSignoffBlock(getActor().base, iAm(t.pending?.by), DATA.controls.filter((c) => t.controls.includes(c.id) && iAm(c.owner)).map((c) => c.id));
export const whyCannotRunTests = (): string | null => runTestsBlock(getActor().base);
export const whyCannotAttest = (c: any): string | null => attestBlock(getActor().base, iAm(c.owner), c.owner);
/** Controls with linked automated tests take their status from the tests; a manual override is blocked (use an exception/waiver). */
export const whyCannotSetStatus = (c: any): string | null => setStatusBlock(getActor().base, iAm(c.owner), c.owner, testsForControl(c.id).length);
/** GAP-091: evidence linked to the control and accepted by someone other than its owner (what a manual Pass needs; the server checks the same). */
export const passEvidence = (c: any): any[] => independentEvidence((DATA.evidence || []) as any[], c.id, (e) => !!e.review?.by && e.review.by === c.owner);
/** BP-016: what may support a new Pass: such evidence with a file (a seeded item whose files were not read yet has its file). */
export const newPassEvidence = (c: any): any[] => { const all = passEvidence(c); const bare = all.filter((e) => e.attachments); return [...all.filter((e) => !e.attachments), ...withFile(bare)]; };
/** Why this status cannot be set by hand (null when it can): the general rule, then Pass without independent evidence. */
export const whyCannotSetStatusTo = (c: any, status: string): string | null => whyCannotSetStatus(c) || passEvidenceBlock(status, newPassEvidence(c).length);
export const whyCannotRequestException = (): string | null => requestExceptionBlock(getActor().base);
export function exceptionState(x: ControlException): "Pending" | "Active" | "Expired" | "Rejected" {
  const a = getApproval(x.approvalId);
  return exceptionStateOf(a?.status, x.expires, today());
}
/** A control's exceptions as the person sees them: an external auditor without who decided them and why (the server leaves it out too). */
export const exceptionsOf = (c: any): ControlException[] => (getActor().base === "auditor" ? (c.exceptions || []).map(exceptionForAuditor) : c.exceptions || []);
export function whyCannotDecideException(c: any, x: ControlException): string | null {
  const a = getApproval(x.approvalId);
  return decideExceptionBlock(exceptionState(x), getActor().base, !!selfReason("", x.requestedBy, c.owner)) || (a ? decisionWhy(a) : "Approval record not found.");
}
/** Audit the expiry of waivers once (call from event handlers, never from render). */
export function sweepExceptions(): void {
  DATA.controls.forEach((c) => (c.exceptions || []).forEach((x: ControlException) => {
    if (!x.expiryLogged && exceptionState(x) === "Expired" && getApproval(x.approvalId)?.status === "Approved") { x.expiryLogged = true; wsLog("control.exception.expired", `${c.id} ${x.id} expired ${x.expires}`, "Control", "System"); }
  }));
}
/** Status derived from automated tests: any failure => Fail; all passing => Pass; otherwise Needs evidence. BP-014: one notice an owner for every
 *  control of theirs that now fails (never to the person who ran it, nor again while it stays Fail). */
function followAll(list: any[]): void {
  const was = new Map(list.map((c) => [c, c.status])); list.forEach(followTests);
  const failed = list.filter((c) => c.status === "Fail" && was.get(c) !== "Fail");
  tellOwners(failed, controlsFailedText, controlsFailedAdminText);
}
function followTests(c: any): void {
  const ts = testsForControl(c.id); if (!ts.length) return;
  const next = statusFromTests(ts.map((t) => t.result)) as string;
  if (c.status !== next) { const from = c.status; c.status = next; wsLog("control.status.followed-tests", `${c.id}: ${from} → ${next} (automated tests)`, "Control"); }
}

export function createControl(input: { title: string; domain: string; owner: string; ownerId?: string }) {
  return viaApi(() => {
    guard(whyCannotManage()); guard(controlTitleBlock(input.title));
    const pre = (input.domain.match(/[A-Z]/g) || ["C"]).slice(0, 3).join("");
    const id = pre + "-" + ([...DATA.controls, ...DATA.archivedControls].filter((c) => c.id.startsWith(pre)).length + 1);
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
    const backing = status === "Pass" ? newPassEvidence(c) : []; guard(passEvidenceBlock(status, backing.length));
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
    const me = getActor(); assertDeciders(["admin", "owner"], [c.owner], NO_EXCEPTION_DECIDER);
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
    x.decidedBy = getActor().name; x.decidedReason = reason.trim();
    wsLog("control.exception." + (decision === "approve" ? "approved" : "rejected"), `${c.id} ${x.id} by ${getActor().name} (requester ${x.requestedBy}), expires ${x.expires}`, "Control");
    return true;
  }, () => post<boolean>(`/controls/${encodeURIComponent(id)}/exceptions/${encodeURIComponent(exId)}`, { decision, reason }));
}
export function addMapping(id: string, fw: string, ref: string) {
  return viaApi(() => {
    const c = need(id); guard(whyCannotManage()); assertNotFrozen("control", id, "control mappings");
    c.map = c.map || {};
    if ((c.map[fw] || []).includes(ref)) return c.map;
    c.map[fw] = (c.map[fw] || []).concat(ref); followRequirement(id, fw, ref, true);
    wsLog("control.mapping.added", `${id} → ${fw} ${ref}`, "Control");
    return c.map;
  }, () => post<Record<string, string[]>>(`/controls/${encodeURIComponent(id)}/mappings`, { fw, ref }));
}
/** The demonstration keeps a catalogue requirement's own map in step with the control's, as the server does. */
function followRequirement(id: string, fw: string, ref: string, on: boolean) {
  if (reqTitle(fw, ref) && (reqCtrl()[fw]?.[ref] ?? []).includes(id) !== on) { toggleReqControl(fw, ref, id, getActor().name, nowStamp().slice(0, 10)); touchFw(); }
}
/** Takes a mapped code off the control: whoever may add one. */
export function removeMapping(id: string, fw: string, ref: string) {
  return viaApi(() => {
    const c = need(id); guard(whyCannotManage()); assertNotFrozen("control", id, "control mappings");
    if (!(c.map?.[fw] || []).includes(ref)) return c.map;
    c.map[fw] = c.map[fw].filter((x: string) => x !== ref); if (!c.map[fw].length) delete c.map[fw];
    followRequirement(id, fw, ref, false); wsLog("control.mapping.removed", `${id} ✕ ${fw} ${ref}`, "Control");
    return c.map;
  }, () => post<Record<string, string[]>>(`/controls/${encodeURIComponent(id)}/mappings`, { fw, ref, on: false }));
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
    const on = need(input.control); on.used = true; // BP-015: it is archived, never deleted, from now on
    const id = "TST-" + String(++TESTSEQ).padStart(2, "0");
    DATA.tests.push({ id, name: input.name, source: input.source || "Custom", controls: [input.control], logic: input.logic || "Custom condition", result: "Needs data", cadence: "On demand", last: "Not yet run", items: [] });
    return { id };
  }, () => post<{ id: string }>("/tests", input));
}
/** BP-015: why nothing is recorded on the test (every control it covers is archived), or null. */
export const testArchivedBlock = (id: string): string | null => (DATA.archivedTests.some((x) => x.id === id) ? TEST_ARCHIVED_BLOCK : null);
export function runTest(id: string) {
  return viaApi(() => {
    guard(whyCannotRunTests()); guard(testArchivedBlock(id)); const t = DATA.tests.find((x) => x.id === id)!; t.evaluated = nowStamp(); // GAP-006: never re-stamps the result's time
    followAll(DATA.controls.filter((x) => t.controls.includes(x.id)));
    return t;
  }, () => post<any>(`/tests/${encodeURIComponent(id)}/run`, {}));
}
export function deactivateTest(id: string) {
  return viaApi(() => { guard(whyCannotManage(), isIntegrationTest(id) ? INTEGRATION_DEACTIVATE_BLOCK : null);
    const covered = DATA.controls.filter((c) => testsForControl(c.id).some((x) => x.id === id));
    DATA.tests = DATA.tests.filter((x) => x.id !== id); DATA.archivedTests = DATA.archivedTests.filter((x) => x.id !== id);
    followAll(covered); // the tests that stay; with none left, a Pass needs other independent evidence (owner decision 2026-12-29, as the server's checksRemoved)
    const fell = covered.filter((c) => backingLost(c.id, LAST_CHECK.deactivated));
    tellOwners(fell, (mine, opens) => controlsUnbackedText(mine, LAST_CHECK.deactivated, opens), (mine, owner) => controlsUnbackedAdminText(mine, owner, LAST_CHECK.deactivated));
    return true;
  }, () => post<boolean>(`/tests/${encodeURIComponent(id)}/deactivate`, {}));
}
export function syncAllTests() {
  return viaApi(() => {
    guard(whyCannotRunTests()); DATA.tests.forEach((t) => { if (!isIntegrationTest(t.id)) t.evaluated = nowStamp(); }); // GAP-006: as the server
    followAll(DATA.controls);
    return DATA.tests.length;
  }, () => post<number>("/tests/sync", {}));
}

/* exports: the file to save. The server builds and records it (POST ws/exports); the demonstration builds it here (lib/reportDocs.ts) */
const library = () => Object.keys(FW_ID); const shown = () => scoped("controls", DATA.controls);
/** BP-006: the list of controls. The Statement of Applicability is a report (Reports), built from the requirements. The audit action keeps its
 *  earlier name, so past entries read the same. */
export const exportControlList = (stepUp?: string) => exportDocument("controls.soa.exported", {}, () => ({ file: controlListFile(shown(), library()), target: `${shown().length} controls` }), stepUp);
/** The cross-framework matrix as shown: one row per control mapped to a chosen catalogue, the requirement codes per catalogue. */
export const exportMatrix = (fws: string[], stepUp?: string) => exportDocument("controls.matrix.exported", { fws }, () => ({ file: matrixFile(shown(), fws), target: `${shown().length} controls`, filter: { filters: { fws: fws.join(",") } } }), stepUp);
export const exportWorkpaper = (id: string, stepUp?: string) => exportDocument("control.workpaper.exported", { target: id }, () => {
  const c = shown().concat(scoped("controls", DATA.archivedControls)).find((x) => x.id === id); if (!c) throw new SodError("Control not found.");
  return { file: workpaperFile(c, allTestsFor(id), library()), target: id, filter: { q: id } };
}, stepUp);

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
  const me = getActor().name; const path = `/ws/controls/${encodeURIComponent(id)}`; // BP-014: both owners are told, never the person who changed it
  notifyDemo(owner, controlOwnerGainedText(me, c as any), path); if (from && !iAm(from)) notifyDemo(from, controlOwnerLostText(me, c as any, owner), path);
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

/* ---------- BP-015: archive, restore (a second person) and delete ---------- */
export interface ControlImpact { use: ControlUse; archiveBlock: string | null; deleteBlock: string | null; restorePending: boolean }
/** A control by id, archived ones included (the demonstration keeps them apart, as the server answers them apart). */
export const anyControl = (id: string): any => DATA.controls.find((x) => x.id === id) ?? DATA.archivedControls.find((x) => x.id === id);
/** Every test that names the control, the ones that only cover archived controls included. */
export const allTestsFor = (id: string): any[] => [...testsForControl(id), ...DATA.archivedTests.filter((t) => t.controls.includes(id))];
export const isRequester = (a: { requestedBy: string }): boolean => iAm(a.requestedBy);
export function pendingRestore(id: string) { sweepExpired(); return pendingFor(CONTROL_RESTORE).find((a) => a.subject === id); }
export const whyCannotDecideRestore = (id: string): string | null => { const a = pendingRestore(id); return a ? decisionWhy(a) : "No restore waits for a decision."; };
function namersOf(id: string): ControlUse {
  const has = (l: unknown) => Array.isArray(l) && l.includes(id); const named = (l: any[], f: (x: any) => unknown) => (l ?? []).filter((x) => has(f(x))).map((x) => `${x.id} ${String(x.name ?? x.title ?? "").slice(0, 80)}`.trim());
  const requirements = Object.entries(reqCtrl()).flatMap(([fw, reqs]) => Object.entries(reqs).filter(([, ids]) => has(ids)).map(([req]) => `${FW_SHORT[fw] || fw} ${req}`));
  return { requirements, risks: named(DATA.risks, (x) => x.linked), policies: named(DATA.policies, (x) => x.mappedControls), tests: named([...DATA.tests, ...DATA.archivedTests], (x) => x.controls), evidence: named(DATA.evidence, (x) => x.controls),
    audits: named(DATA.audits, (x) => x.shared?.controls), issues: named(DATA.issues, (x) => x.linkedControls), requests: (DATA.evidenceRequests as any[]).filter((x) => x.controlId === id).map((x) => String(x.id)) };
}
const openAbout = (c: any): string[] => [...exceptionsOf(c).filter((x) => exceptionState(x) === "Pending").map((x) => `exception request ${x.id}`),
  ...(DATA.evidenceRequests as any[]).filter((x) => x.controlId === c.id && ["Open", "Submitted", "Rejected", "Overdue"].includes(x.status)).map((x) => `evidence request ${x.id}`)];
function impactOf(id: string): ControlImpact {
  const c = anyControl(id); if (!c) throw new SodError("Control not found."); const use = namersOf(id); const held = frozenReason("control", id);
  // the demonstration's own library controls carry no mark: every control that was not added by hand is one
  return { use, archiveBlock: held ?? archiveControlBlock({ id, archived: !!c.archived, open: openAbout(c) }), deleteBlock: held ?? deleteControlBlock({ id, library: !c.custom, ever: !!(c.used || c.exceptions?.length || c.attestation || c.backingLost), use, restoring: !!c.archived && !!pendingRestore(id) }), restorePending: !!pendingRestore(id) };
}
/** What archiving the control takes out, and why it cannot be archived or deleted now (production: the server's answer). */
export const controlImpact = (id: string): Promise<ControlImpact> => viaApi(() => { guard(whyCannotManage()); return impactOf(id); }, () => apiFetch<ControlImpact>(`/ws/controls/${encodeURIComponent(id)}/impact`));
const isIdle = (t: any) => t.controls.length > 0 && !t.controls.some((x: string) => DATA.controls.some((c) => c.id === x));
export function archiveControl(id: string, reason: string) {
  return viaApi(() => {
    const c = need(id); guard(whyCannotManage()); assertNotFrozen("control", id, "archiving"); const r = reasonText(reason, 10, CONTROL_ARCHIVE_REASON);
    const i = impactOf(id); guard(i.archiveBlock); const me = getActor().name;
    c.archived = { at: new Date().toISOString(), by: me, byId: "", reason: r };
    DATA.controls = DATA.controls.filter((x) => x.id !== id); DATA.archivedControls = [c, ...DATA.archivedControls];
    DATA.archivedTests = [...DATA.archivedTests, ...DATA.tests.filter(isIdle)]; DATA.tests = DATA.tests.filter((t) => !isIdle(t)); refreshFrameworkCounts();
    wsLog("control.archived", `${id} ${c.title} (${c.status}, owner ${c.owner}) by ${me}: ${r}; linked when archived: ${controlUseText(i.use)}`, "Control");
    if (!iAm(c.owner)) notifyDemo(c.owner, `${me} archived control ${id} ${String(c.title).slice(0, 80)}, which you own.`, `/ws/controls/${encodeURIComponent(id)}`);
    return true;
  }, () => post<unknown>(`/controls/${encodeURIComponent(id)}/archive`, { reason }).then(() => true));
}
/** Asks for the restore; a second admin or owner approves it. */
export function requestRestore(id: string, reason: string) {
  return viaApi(() => {
    const c = anyControl(id); if (!c) throw new SodError("Control not found."); guard(whyCannotManage()); const r = reasonText(reason, 10, CONTROL_RESTORE_REASON);
    if (!c.archived) throw new SodError(`Control ${id} is not archived.`);
    if (pendingRestore(id)) throw new SodError(`Restoring control ${id} already waits for approval.`);
    const a = requestApproval({ kind: CONTROL_RESTORE, title: `Restore control ${id} ${String(c.title).slice(0, 80)}`, subject: id, payload: { controlId: id, reason: r }, needs: 1, approverRoles: ["admin", "owner"], ttlHours: CONTROL_RESTORE_TTL_H });
    wsLog("control.restore.requested", `${id} (${a.id}) by ${getActor().name}: ${r}`, "Control"); return { approvalId: a.id };
  }, () => post<{ approvalId: string }>(`/controls/${encodeURIComponent(id)}/restore`, { reason }));
}
export function decideRestore(id: string, decision: "approve" | "reject" | "withdraw", reason = "") {
  const a = pendingRestore(id);
  return viaApi(() => {
    if (!a) throw new SodError("No restore waits for a decision."); const c = anyControl(id); if (!c?.archived) throw new SodError(`Control ${id} is not archived.`);
    if (decision === "withdraw") { engineWithdraw(a.id); return true; }
    guard(decisionWhy(a)); if (decision === "reject") { engineReject(a.id, reason); return true; }
    guard(frozenReason("control", id)); engineApprove(a.id, reason); const was = c.archived; delete c.archived;
    DATA.archivedControls = DATA.archivedControls.filter((x) => x.id !== id); DATA.controls = [...DATA.controls, c];
    DATA.tests = [...DATA.tests, ...DATA.archivedTests.filter((t) => !isIdle(t))]; DATA.archivedTests = DATA.archivedTests.filter(isIdle); refreshFrameworkCounts();
    wsLog("control.restored", `${id} approved by ${getActor().name}; requested by ${a.requestedBy}; archived ${was.at.slice(0, 10)} by ${was.by}: ${was.reason}`, "Control");
    let fell = false; if (testsForControl(id).length) followAll([c]); else fell = backingLost(id, "the control was archived"); // the status its tests and evidence give it now
    if (!iAm(c.owner)) notifyDemo(c.owner, controlRestoredText({ id, title: String(c.title) }, fell), `/ws/controls/${encodeURIComponent(id)}`);
    return true;
  }, () => (a ? post<unknown>(`/four-eyes/${encodeURIComponent(a.id)}/${decision}`, { reason }).then(() => true) : Promise.reject(new SodError("No restore waits for a decision."))));
}
/** Deletes a control added by mistake that nothing ever named. */
export function deleteControl(id: string, reason: string) {
  return viaApi(() => {
    const c = anyControl(id); if (!c) throw new SodError("Control not found."); guard(whyCannotManage()); assertNotFrozen("control", id, "deletion"); const r = reasonText(reason, 10, CONTROL_DELETE_REASON);
    guard(impactOf(id).deleteBlock); DATA.controls = DATA.controls.filter((x) => x.id !== id); DATA.archivedControls = DATA.archivedControls.filter((x) => x.id !== id);
    wsLog("control.deleted", `${id} ${c.title} (owner ${c.owner}) by ${getActor().name}: ${r}`, "Control"); return true;
  }, () => post<unknown>(`/controls/${encodeURIComponent(id)}/delete`, { reason }).then(() => true));
}
