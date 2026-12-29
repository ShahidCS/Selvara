/* Evidence requests (WS4) in the browser, shared by Controls, Frameworks, Evidence and My Work. Contract: docs/security/SOD_MATRIX.md section
 * 20. Phase 4c: an external auditor requests too (only within their live engagement scope; never the reviewer), and the company decides when
 * Overdue starts (the end of the due day or a time of day on it). Follow-up decisions A and B: an auditor's duplicate joins the open request as
 * a co-requester; requests tied to an audit engagement ("Q3 board minutes"), whose submitted evidence is shared with it. Follow-up 3: a company
 * admin adds an external auditor to an open request as a co-requester (within that auditor's live scope), or removes one an admin added. Production (API mode): every call goes to the server (server/ws/evidenceRequests.ts), which decides and audits; the workspace then
 * reloads. The demonstration build runs the same rules (lib/evidenceRequests.ts) over its in-memory data, with the personas as people and
 * in-app notices kept in this tab (lib/demoNotices.ts). Nothing here is the control: a refusal is explained before the server is asked. */
import { DATA } from "@/lib/data";
import { ROLES } from "@/lib/rbac";
import { wsLog } from "@/lib/audit";
import { getActor, isSamePerson, SodError } from "@/lib/sod";
import { bumpData, createStore } from "@/lib/store";
import { keepDemoFile, dropDemoFile } from "@/lib/demoFiles";
import { sizeText } from "@/lib/uploadPolicy";
import { notifyDemo } from "@/lib/demoNotices";
import { ER_ANSWERED_TEXT, ER_STILL_TO_SHARE, erShareText, erWaitingAuditors,
  ER_ASSIGNEE_ROLES, ER_CO_PICK, ER_ENGAGEMENT_DONE, ER_ID, ER_JOIN_HIDDEN, ER_LIBRARY_ROLES, ER_LIVE, ER_NO_ENGAGEMENT, ER_NOTE_MAX, ER_OVERDUE_AT, ER_OVERDUE_AT_BAD, ER_REMINDER, ER_TYPES_BAD, ER_VIEW_ROLES,
  erAlreadyYoursBlock, erAssigneeBlock, erAuditor, erAuditorAsked, erCancelBlock, erCoAddBlock, erCoAdminBlock, erCoRemoveBlock, erCoRequesters, erOutsideScope, erDeadlineBlock, erDueAt, erDueBlock, erDuplicateBlock, erEarlierDue, erEvidenceType, erInScopeOf,
  erInstructionsBlock, erOverdueAtOf, erOverdueAtText, erPath, erPathFor, erReassignBlock, erReminderNow, erRequestBlock, erReviewerBlock, erSameTarget, erStatusNow, erSubmitBlock,
  erTitle, erTitleBlock, erTypeBlock, erTypesOf, erUploadBlock, erWithdrawBlock, type ErOverdueAt, type ErStatus,
} from "@/lib/evidenceRequests";
import { evidenceReviewerRoleBlock, localDayOf } from "@/lib/rulesWs";
import { demoSuspended } from "@/lib/teamRoles";
import { effectiveZone, validZone, zoneStore } from "@/lib/timeZone";
import { auditorVersion, fileKey, keepAccepted } from "@/lib/evidenceVersions";
import { addSharedDemo, assertEvidenceOpen, assignedTo, auditorScope, auditorScopeFor, engagementLive, findAudit, fwIdOf, sharedOf } from "./audits";
import { evidenceStoppedDemo } from "./evidenceBacking";
import { viaApi } from "./http";
import { wsPost, wsUpload } from "./ws";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface ErFile { id: string; name: string; size: string; by: string; at: string; can?: { view: boolean; download: boolean }; localId?: string }
export interface EvRequest {
  id: string; title: string; controlId: string | null; controlTitle: string | null; fw: string | null; ref: string | null;
  requester: string; assignee: string; requesterId?: string; assigneeId?: string; due: string; dueAt: number;
  /** phase 4c: the deadline's time of day ("HH:MM") when the company set one; null or missing: the end of the due day */ dueTime?: string | null;
  /** phase 4c: asked by an external auditor */ byAuditor?: boolean; instructions: string; types: string[]; status: ErStatus;
  /** follow-up decision A: external auditors who joined it, with their notes (one who withdrew is kept, marked) */
  coRequesters?: { name: string; at: string; note: string; due: string; withdrawn?: { at: string; reason: string } | null; userId?: string;
    /** follow-up 3: added by a company admin; removed by one (with the reason) */ added?: { by: string; at: string } | null; removed?: { by: string; at: string; reason: string } | null }[];
  /** decision B: the audit engagement it is for (instead of a control or requirement); `orphan`: that engagement is no longer live */
  engagementId?: string | null; engagementName?: string | null; orphan?: boolean;
  evidenceIds: string[]; drafts: ErFile[];
  submissions: { n: number; at: string; by: string; evidenceId: string; ver: number; files: ErFile[]; note: string }[];
  rejection: { reason: string; by: string; at: string; evidenceId: string } | null; cancelled: { reason: string; by: string; at: string } | null;
  events: { status: string; at: string; by: string; note?: string }[]; you?: { requester: boolean; assignee: boolean; library: boolean; coRequester?: boolean };
  /** the demonstration: when the reminder and the overdue notice were sent (once each per due date) */ notified?: { reminder: number | null; overdue: number | null };
  _v?: number; _stamps?: unknown;
}
/** The company's settings (reminder days before the due date; when Overdue starts), as the server last sent them; for an external auditor in
 *  production, the people they may ask (names and opaque references: an auditor never receives member ids or the member list); for a company
 *  admin in production (follow-up 3), the external auditors with a live engagement, who may be added to a request (member ids). */
export const erMeta = createStore<{ reminderDays: number; overdueAt: ErOverdueAt; assignees: { id: string; name: string }[]; auditors?: { id: string; name: string }[] }>({ reminderDays: ER_REMINDER.default, overdueAt: ER_OVERDUE_AT.default, assignees: [], auditors: [] });
const enc = encodeURIComponent;
const PRODUCTION = (process.env.NEXT_PUBLIC_API_MODE || "mock") === "http" && !!process.env.NEXT_PUBLIC_API_BASE_URL;
const base = (role: string) => role.replace(/\d+$/, "");
const me = () => getActor();
const isoNow = () => new Date().toISOString();
/** The viewer's time zone (their own, else the company's, else the browser's), for "today" and the end of the due day. */
const tz = () => { try { return effectiveZone(); } catch { return undefined; } };

/* ---------------- who ---------------- */
/** The people who may be asked (production: the company's active members with My Work; the demonstration: the company's personas). */
export interface ErPerson { id: string; name: string; role: string }
export function eligibleAssignees(members: { id: string; name: string; role: string }[] = []): ErPerson[] {
  // an external auditor in production: the server's list of eligible people (already filtered; references, never member ids)
  if (PRODUCTION && erAuditor(me().base)) return erMeta.get().assignees.map((p) => ({ ...p, role: "member" })).filter((p) => !isSamePerson(p.name, me().name));
  const list = PRODUCTION ? members : ROLES.filter((r) => r.tenant && r.spaces.includes("ws")).map((r) => ({ id: r.person, name: r.person, role: base(r.id) }));
  return list.filter((p) => (ER_ASSIGNEE_ROLES as readonly string[]).includes(base(p.role)) && !isSamePerson(p.name, me().name)).sort((a, b) => a.name.localeCompare(b.name));
}
/** Why this person may not request evidence: their role, or (an external auditor) no live engagement. Production: the server decides. */
export function whyCannotRequest(): string | null {
  const role = erRequestBlock(me().base); if (role) return role;
  const s = erAuditor(me().base) ? auditorScope() : null; // null in production: the server checks the auditor's scope
  return s && s.engagements.size === 0 ? ER_NO_ENGAGEMENT : null;
}
/** Decision B: why this person may not request evidence for this engagement (an auditor: only their own live one; a company admin or owner:
 *  any not complete). Production: the server decides (the screens hide the button for an engagement that is not live for an auditor). */
export function whyCannotRequestFor(engagementId: string): string | null {
  const why = whyCannotRequest(); if (why) return why;
  const s = erAuditor(me().base) ? auditorScope() : null;
  if (s && !s.engagements.has(engagementId)) return "Auditor access for this engagement is not live.";
  const a = findAudit(engagementId); return a?.stage === "Complete" ? ER_ENGAGEMENT_DONE : null;
}
/** Whether this person is a co-requester still on the request. */
const coOf = (x: EvRequest, name: string = me().name) => erCoRequesters(x).some((c) => isSamePerson(c.name, name));
/** The page of a request for the signed-in person (an external auditor's are under Evidence). */
export const requestPath = (id: string) => erPathFor(id, me().base);
export const canViewRequests = (role: string = me().roleId): boolean => (ER_VIEW_ROLES as readonly string[]).includes(base(role));
export const inLibrary = (role: string = me().roleId): boolean => (ER_LIBRARY_ROLES as readonly string[]).includes(base(role));
/** The requests this person sees: the Evidence library all of them, anyone else theirs (the server sends only those in production). */
export function visibleRequests(): EvRequest[] {
  if (!canViewRequests()) return [];
  sweepDemo();
  const all = (DATA as any).evidenceRequests as EvRequest[];
  if (PRODUCTION || inLibrary()) return all;
  if (erAuditor(me().base)) { const s = auditorScope(); return s ? all.filter((x) => (isSamePerson(x.requester, me().name) || coOf(x)) && erInScopeOf(s, x)) : []; } // their own or joined, in scope
  return all.filter((x) => isSamePerson(x.assignee, me().name) || isSamePerson(x.requester, me().name) || coOf(x));
}
export const findRequest = (id: string): EvRequest | undefined => visibleRequests().find((x) => x.id === id);
export const youOf = (x: EvRequest) => x.you ?? { requester: isSamePerson(x.requester, me().name), assignee: isSamePerson(x.assignee, me().name), library: inLibrary(), coRequester: coOf(x) };
/** An external auditor's engagement-level request whose engagement is no longer live (a company admin may cancel it). */
export const orphanOf = (x: EvRequest): boolean => (PRODUCTION ? !!x.orphan : !!x.engagementId && !!x.byAuditor && !engagementLive(x.engagementId));
/** What the person may do on a request (the server decides again). */
export function whyCannot(x: EvRequest, what: "upload" | "submit" | "reassign" | "cancel" | "withdraw"): string | null {
  const y = youOf(x);
  if (what === "upload") return erUploadBlock({ status: x.status, assignee: y.assignee, files: x.drafts.length });
  if (what === "submit") return erSubmitBlock({ status: x.status, assignee: y.assignee, files: x.drafts.length });
  if (what === "reassign") return erReassignBlock({ status: x.status, requester: y.requester, role: me().base });
  if (what === "withdraw") return erWithdrawBlock({ status: x.status, coRequester: !!y.coRequester });
  return erCancelBlock({ status: x.status, requester: y.requester, role: me().base, orphan: !y.requester && orphanOf(x) });
}
/** The demonstration's own files of a request for this person: the library all of them, the assignee their own. */
/** BP-013: an external auditor sees a submission once its files are the evidence's accepted version, and never why one was returned. */
function forAuditor(x: EvRequest): EvRequest {
  const ok = (s: EvRequest["submissions"][number]) => { const e = DATA.evidence.find((y) => y.id === s.evidenceId); const v = e && auditorVersion(e as Parameters<typeof auditorVersion>[0]); const keys = new Set((v?.attachments ?? []).map(fileKey)); return s.files.length > 0 && s.files.every((f) => keys.has(f.localId ?? f.id)); };
  const submissions = x.submissions.filter(ok);
  return { ...x, drafts: [], submissions, evidenceIds: [...new Set(submissions.map((s) => s.evidenceId))], rejection: null, events: x.events.map((e) => (["Submitted", "Rejected", "Open"].includes(e.status) ? { status: e.status, at: e.at, by: e.by } : e)) };
}
const mineOnly = (x: EvRequest) => (inLibrary() ? x : erAuditor(me().base) ? forAuditor(x)
  : { ...x, drafts: x.drafts.filter((f) => isSamePerson(f.by, me().name)), submissions: x.submissions.filter((s) => isSamePerson(s.by, me().name)) });
export const viewOf = (x: EvRequest): EvRequest => (PRODUCTION ? x : mineOnly(x));

/* ---------------- the demonstration's sweep: overdue and reminders, once each ---------------- */
function controlOwner(id: string | null): string | null { return id ? String(DATA.controls.find((c: any) => c.id === id)?.owner ?? "") || null : null; }
export function sweepDemo(now = Date.now()) {
  if (PRODUCTION) return;
  const days = erMeta.get().reminderDays;
  for (const x of ((DATA as any).evidenceRequests ?? []) as EvRequest[]) {
    x.notified ??= { reminder: null, overdue: null };
    const st = erStatusNow(x, now);
    if (st === "Overdue" && x.status !== "Overdue") {
      const from = x.status; x.status = "Overdue"; x.events.push({ status: "Overdue", at: isoNow(), by: "System" });
      wsLog("evidence.request.overdue", `${x.id}: ${from} → Overdue; due ${x.due}`, "Control", "System");
      if (!x.notified.overdue) {
        x.notified.overdue = now;
        const late = `Overdue: ${x.assignee} has not submitted ${x.title} (due ${x.due}).`; const owner = controlOwner(x.controlId);
        tellRequester(x, late); if (owner && !isSamePerson(owner, x.requester)) notifyDemo(owner, late, erPath(x.id));
        notifyDemo(x.assignee, `Overdue: ${x.title}, due ${x.due}. Upload and submit the evidence.`, erPath(x.id));
        tellCo(x, `Overdue: ${x.assignee} has not submitted ${x.title} (due ${x.due}).`);
      }
    } else if (erReminderNow(x, now, days)) {
      x.notified.reminder = now;
      wsLog("evidence.request.reminder.sent", `${x.id}: due ${x.due}; reminder ${days} day${days === 1 ? "" : "s"} before`, "Control", "System");
      notifyDemo(x.assignee, `Reminder: ${x.title} is due ${x.due}.`, erPath(x.id));
    }
  }
}

/** The requester's page of a request (under Evidence when an external auditor asked). */
const reqPath = (x: EvRequest) => erPathFor(x.id, x.byAuditor ? "auditor" : "");
/** Whether an external auditor hears about the request now, as the server decides: only while they may open it. */
const auditorHears = (x: EvRequest, name: string) => erInScopeOf(auditorScopeFor(name), x);
/** Tells the person who asked: a member of the company always, an external auditor while they may open the request. */
function tellRequester(x: EvRequest, text: string, path = reqPath(x)) { if (!x.byAuditor || auditorHears(x, x.requester)) notifyDemo(x.requester, text, path); }
/** Tells the co-requesters still on the request who may open it now (external auditors: their page is under Evidence). */
function tellCo(x: EvRequest, text: string, more: (name: string) => string = () => "") { for (const c of erCoRequesters(x)) if (auditorHears(x, c.name)) notifyDemo(c.name, text + more(c.name), erPathFor(x.id, "auditor")); }
/** The demonstration's company zone for a set time of day (UTC when none is set, as on the server). */
const companyZone = () => validZone(zoneStore.get().company) ?? undefined;
/** A deadline under the company's setting as it is now: the end of the due day (in the viewer's zone, as before), or the set time of day. */
function deadline(due: string): { dueAt: number; dueTime: string | null } {
  const at = erMeta.get().overdueAt;
  const dueAt = at === "end-of-day" ? erDueAt(due, at, tz()) : erDueAt(due, at, companyZone());
  const late = erDeadlineBlock(dueAt, Date.now()); if (late) throw new SodError(late);
  return { dueAt, dueTime: at === "end-of-day" ? null : at };
}
const personaRole = (name: string) => base(ROLES.find((r) => isSamePerson(r.person, name))?.id ?? "");

/* ---------------- requesting ---------------- */
export interface NewRequestInput { controlId?: string | null; fw?: string | null; ref?: string | null; /** decision B */ engagementId?: string | null; title?: string; assignee: ErPerson | null; due: string; instructions: string; types: string[] }
function checkInput(i: NewRequestInput) {
  const bad = erRequestBlock(me().base); if (bad) throw new SodError(bad);
  if (i.engagementId && (i.controlId || i.fw || i.ref)) throw new SodError("A request for an engagement names no control or requirement: choose one or the other.");
  if (!i.engagementId && !i.controlId && !(i.fw && i.ref)) throw new SodError("Choose the control or the framework requirement the evidence is for.");
  if (i.engagementId) { const tb = erTitleBlock(i.title ?? ""); if (tb) throw new SodError(tb); }
  if (!i.assignee) throw new SodError("Choose who should provide the evidence.");
  const a = erAssigneeBlock({ role: i.assignee.role, self: isSamePerson(i.assignee.name, me().name), name: i.assignee.name }); if (a) throw new SodError(a);
  const d = erDueBlock(i.due, Date.now(), tz()); if (d) throw new SodError(d);
  const ins = erInstructionsBlock(i.instructions); if (ins) throw new SodError(ins);
  if (!erTypesOf(i.types)) throw new SodError(ER_TYPES_BAD);
}
function createDemo(i: NewRequestInput): { id: string; joined?: boolean; outcome?: string } {
  const auditor = erAuditor(me().base);
  const engagementId = i.engagementId || null;
  const s = auditor && !erRequestBlock(me().base) ? auditorScope() : null;
  if (auditor && !erRequestBlock(me().base)) { // phase 4c: an external auditor, only inside a live engagement's scope (as the server)
    if (!s || s.engagements.size === 0) throw new SodError(ER_NO_ENGAGEMENT);
    const t = { controlId: i.controlId ?? null, fw: i.fw && i.ref ? i.fw : null, engagementId };
    if (!erInScopeOf(s, t)) throw new SodError(engagementId ? "Audit not found." : t.controlId && !s.controls.has(t.controlId) ? "Control not found." : "Requirement not found.");
  }
  checkInput(i);
  const list = (DATA as any).evidenceRequests as EvRequest[]; const who = i.assignee!;
  const c = i.controlId ? DATA.controls.find((x: any) => x.id === i.controlId) : null;
  if (i.controlId && !c) throw new SodError("Control not found.");
  const eng = engagementId ? findAudit(engagementId) : null;
  if (engagementId && !eng) throw new SodError("Audit not found.");
  if (eng?.stage === "Complete") throw new SodError(ER_ENGAGEMENT_DONE);
  const fw = (DATA.frameworks as any[]).find((f) => f.id === i.fw);
  const title = engagementId ? (i.title ?? "").trim().replace(/\s+/g, " ") : erTitle({ controlId: i.controlId, controlTitle: c?.title ?? null, fw: i.fw, ref: i.ref, fwName: fw?.name });
  const asked = { controlId: i.controlId ?? null, fw: i.fw && i.ref ? i.fw : null, ref: i.fw && i.ref ? i.ref : null, engagementId, title };
  const live = list.find((x) => ["Open", "Submitted", "Rejected", "Overdue"].includes(x.status) && isSamePerson(x.assignee, who.name) && erSameTarget({ ...x, engagementId: x.engagementId ?? null }, asked));
  if (live) {
    if (!auditor) throw new SodError(erDuplicateBlock(who.name, live.id, me().base));
    return joinDemo(live, s!, i.instructions.trim(), i.due);
  }
  const dl = deadline(i.due);
  let n = list.length + 1; while (list.some((x) => x.id === `ER-${n}`)) n++;
  const id = `ER-${n}`;
  const x: EvRequest = { id, title, controlId: asked.controlId, controlTitle: c?.title ?? null, fw: asked.fw, ref: asked.ref, ...(eng ? { engagementId: eng.id, engagementName: eng.name } : {}),
    requester: me().name, assignee: who.name, due: i.due, dueAt: dl.dueAt, dueTime: dl.dueTime, ...(auditor ? { byAuditor: true } : {}),
    instructions: i.instructions.trim(), types: erTypesOf(i.types)!,
    status: "Open", evidenceIds: [], drafts: [], submissions: [], rejection: null, cancelled: null, events: [{ status: "Open", at: isoNow(), by: me().name }], notified: { reminder: null, overdue: null } };
  list.unshift(x);
  wsLog("evidence.request.created", `${id}: ${x.title}${eng ? `; for engagement ${eng.id} ${eng.name}` : ""}; assigned to ${who.name} by ${me().name}${auditor ? " (external auditor)" : ""}; due ${x.due}${dl.dueTime ? ` at ${dl.dueTime}` : ""}${x.types.length ? `; expects ${x.types.join(", ")}` : ""}`, "Control");
  notifyDemo(who.name, `${me().name} asked you for evidence: ${x.title}, due ${x.due}.`, erPath(id));
  bumpData();
  return { id };
}
/** Decision A (the demonstration, as the server): the signed-in external auditor joins an open request someone else made. */
function joinDemo(x: EvRequest, s: NonNullable<ReturnType<typeof auditorScope>>, note: string, due: string): { id: string; joined: boolean; outcome: string } {
  if (!erInScopeOf(s, x)) throw new SodError(ER_JOIN_HIDDEN);
  if (isSamePerson(x.requester, me().name) || coOf(x)) throw new SodError(erAlreadyYoursBlock(x.id));
  const at = isoNow(); const before = x.due; const moved = erEarlierDue(x, due);
  x.coRequesters = [...(x.coRequesters ?? []), { name: me().name, at, note, due }];
  if (moved) { const dl = deadline(due); x.due = due; x.dueAt = dl.dueAt; x.dueTime = dl.dueTime; x.notified = { reminder: null, overdue: null }; }
  const kept = moved ? `due ${before} → ${x.due}` : `due ${x.due} kept (${x.status === "Submitted" ? "already submitted" : due === before ? "the same date" : `${due} asked, later`})`;
  x.events.push({ status: "Joined", at, by: me().name, note: `${me().name} joined as a co-requester; ${kept}` });
  wsLog("evidence.request.joined", `${x.id}: ${me().name} (external auditor) joined as a co-requester; ${kept}`, "Control");
  const when = moved ? ` The due date is now ${x.due}.` : "";
  notifyDemo(x.assignee, `${me().name} also asked you for ${x.title}. Read their note on the request.${when}`, erPath(x.id));
  tellRequester(x, `${me().name} (external auditor) joined your request ${x.id} for ${x.title}.${when}`, reqPath(x));
  bumpData();
  return { id: x.id, joined: true, outcome: `joined ${x.id}` };
}
/** One request (a control and/or a framework requirement, or an engagement with a title). An external auditor's duplicate joins the open
 *  request (`joined`). */
export function requestEvidence(i: NewRequestInput) {
  return viaApi(() => createDemo(i), () => wsPost<{ id: string; joined?: boolean; outcome?: string }>("/ws/evidence-requests", { controlId: i.controlId ?? undefined, fw: i.fw ?? undefined, ref: i.ref ?? undefined,
    engagementId: i.engagementId ?? undefined, title: i.engagementId ? i.title : undefined, assigneeId: i.assignee?.id, due: i.due, instructions: i.instructions, types: i.types }));
}
/** The Controls bulk action's single record (the demonstration; production runs POST ws/bulk/controls.request-evidence). */
export const requestEvidenceDemo = (controlId: string, i: Omit<NewRequestInput, "controlId">) => createDemo({ ...i, controlId });

/* ---------------- answering ---------------- */
const need = (id: string) => { const x = findRequest(id); if (!x) throw new SodError("Evidence request not found."); return x; };
/** The assignee adds a file: the demonstration keeps a chosen file in this tab only; production uploads it (checked by the server). */
export function uploadToRequest(id: string, file: File) {
  return viaApi(() => {
    const x = need(id); const why = whyCannot(x, "upload"); if (why) throw new SodError(why);
    const t = erTypeBlock(file.name, x.types); if (t) { wsLog("file.refused", `Evidence request ${id}: ${file.name}: type-not-expected (expects ${x.types.join(", ")})`, "Security"); throw new SodError(t); }
    const localId = keepDemoFile(file);
    x.drafts.push({ id: localId, name: file.name.normalize("NFC"), size: sizeText(file.size), by: me().name, at: isoNow(), localId });
    wsLog("evidence.request.file.added", `${id}: ${file.name} (${sizeText(file.size)}) by ${me().name}; not submitted yet`, "Control");
    bumpData(); return { id: localId };
  }, () => wsUpload<{ id: string }>(`/ws/evidence-requests/${enc(id)}/files`, file));
}
export function discardDraft(id: string, fileId: string) {
  return viaApi(() => {
    const x = need(id); const f = x.drafts.find((y) => y.id === fileId); if (!f) throw new SodError("File not found.");
    if (!youOf(x).assignee) throw new SodError("Only the person asked for this evidence can discard their files.");
    x.drafts = x.drafts.filter((y) => y.id !== fileId); dropDemoFile(f.localId);
    wsLog("evidence.request.file.discarded", `${id}: ${f.name} discarded by ${me().name} before it was submitted`, "Control");
    bumpData(); return true;
  }, () => wsPost<void>(`/ws/evidence-requests/${enc(id)}/files/${enc(fileId)}/remove`, {}).then(() => true));
}
function submitDemo(id: string, noteIn: string) {
  const x = need(id); const why = whyCannot(x, "submit"); if (why) throw new SodError(why);
  const evId = x.evidenceIds.at(-1); const late = evId ? assertEvidenceOpen(evId, "new version (evidence request)") : ""; // GAP-025, BP-002: before anything changes, as the server does
  const note = noteIn.trim().slice(0, 500); const at = isoNow(); const who = me().name; const files = x.drafts; x.drafts = [];
  const prev = x.evidenceIds.length ? DATA.evidence.find((e: any) => e.id === x.evidenceIds[x.evidenceIds.length - 1]) : null;
  let ev: any;
  if (prev) {
    ev = prev; const earlier = new Set(x.submissions.flatMap((s) => s.files.map((f) => f.id))); const from = ev.ver; const counted = ev.review?.status === "Accepted"; keepAccepted(ev);
    for (const f of ev.attachments.filter((a: any) => earlier.has(a.localId ?? a.id))) (ev.retained ??= []).push({ ...f, ver: from, removedInVer: from + 1, removedAt: at, removedBy: who, note: `Replaced when ${id} was submitted again` });
    ev.attachments = [...ev.attachments.filter((a: any) => !earlier.has(a.localId ?? a.id)), ...files.map((f) => ({ name: f.name, size: f.size, by: who, localId: f.localId }))];
    ev.ver = from + 1; ev.updated = at; ev.history.push({ ver: ev.ver, at, by: who, note: `Submitted again for ${id}${note ? `: ${note}` : ""}` });
    if (x.controlId && !(ev.controls ?? []).includes(x.controlId)) ev.controls = [...(ev.controls ?? []), x.controlId];
    if (ev.review?.status !== "Pending review") { wsLog("evidence.review.reset", `${ev.id} v${ev.ver}: ${ev.review?.status} → Pending review after a new submission for ${id}`, "Control"); ev.review = { status: "Pending review" }; }
    wsLog("evidence.version.created", `${ev.id} v${ev.ver} by ${who} for evidence request ${id}${late}`, "Control");
    evidenceStoppedDemo(ev, { why: "has a new version that waits for review", counted });
  } else {
    let n = 209 + DATA.evidence.length; while (DATA.evidence.some((e: any) => e.id === "EV-" + n)) n++;
    ev = { id: "EV-" + n, name: x.title, type: erEvidenceType(files[0].name), updated: at, by: who, note: note || `Submitted for evidence request ${id}`, ver: 1,
      attachments: files.map((f) => ({ name: f.name, size: f.size, by: who, localId: f.localId })), history: [{ ver: 1, at, by: who, note: `Submitted for ${id}${note ? `: ${note}` : ""}` }],
      review: { status: "Pending review" }, controls: x.controlId ? [x.controlId] : [], requestIds: [] };
    DATA.evidence.unshift(ev);
    wsLog("evidence.created", `${ev.id} v1 collected by ${who} for evidence request ${id}${ev.controls.length ? `; supports ${ev.controls.join(", ")}` : ""}`, "Control");
  }
  ev.requestIds = [...new Set([...(ev.requestIds ?? []), id])];
  const contributors = [ev.by, ...ev.history.map((h: any) => h.by), ...ev.attachments.map((a: any) => a.by)];
  const ok = (name?: string) => !!name && !demoSuspended(name) && !contributors.some((c: string) => isSamePerson(c, name)) && !isSamePerson(name, x.assignee) && !(x.byAuditor && isSamePerson(name, x.requester)) && !coOf(x, name);
  let cleared = false; const clear = () => { delete ev.reviewer; cleared = true; wsLog("evidence.reviewer.unassigned", `${ev.id} v${ev.ver}: the named reviewer may not review it now (a contributor, the assignee of ${id}, or not an active member); a company admin assigns one`, "Control"); };
  if (x.byAuditor) { // phase 4c (independence): never the auditor; the control's owner when they may review, else a company admin assigns one
    if (!ok(ev.reviewer?.name)) {
      const owner = controlOwner(x.controlId);
      if (owner && !evidenceReviewerRoleBlock(owner, personaRole(owner)) && ok(owner)) { ev.reviewer = { name: owner, at, by: who }; wsLog("evidence.reviewer.assigned", `${ev.id} v${ev.ver}: ${owner} (the owner of ${x.controlId})`, "Control"); }
      else if (ev.reviewer) clear();
    }
  } else if (!ok(ev.reviewer?.name) && ok(x.requester)) { ev.reviewer = { name: x.requester, at, by: who }; wsLog("evidence.reviewer.assigned", `${ev.id} v${ev.ver}: ${x.requester} (the requester of ${id})`, "Control"); }
  else if (ev.reviewer && !ok(ev.reviewer.name)) clear();
  const from = x.status; x.status = "Submitted"; x.evidenceIds = [...new Set([...x.evidenceIds, ev.id])];
  x.submissions.push({ n: x.submissions.length + 1, at, by: who, evidenceId: ev.id, ver: ev.ver, files: files.map((f) => ({ ...f })), note });
  x.events.push({ status: "Submitted", at, by: who, ...(note ? { note } : {}) });
  wsLog("evidence.request.submitted", `${id}: ${from} → Submitted by ${who}; ${files.length} file${files.length === 1 ? "" : "s"} as ${ev.id} v${ev.ver}, waiting for review`, "Control");
  tellRequester(x, x.byAuditor ? ER_ANSWERED_TEXT(who, x.title) : `${who} submitted evidence for ${x.title} (${ev.id}). It is waiting for review.`, x.byAuditor ? reqPath(x) : `/ws/evidence/${ev.id}`);
  tellCo(x, ER_ANSWERED_TEXT(who, x.title)); // BP-013: answered; never the evidence's id
  if (ev.reviewer?.name && !isSamePerson(ev.reviewer.name, x.requester)) notifyDemo(ev.reviewer.name, `${who} submitted evidence ${ev.id} for ${x.title}. Review it.`, `/ws/evidence/${ev.id}`);
  else if (!ev.reviewer && (x.byAuditor || cleared || demoSuspended(x.requester))) for (const r of ROLES.filter((p) => p.tenant && base(p.id) === "admin")) notifyDemo(r.person, `Evidence ${ev.id} for ${x.title} (requested by ${x.byAuditor ? "the external auditor " : ""}${x.requester}) needs a reviewer. Assign one.`, `/ws/evidence/${ev.id}`);
  bumpData();
  return { evidenceId: ev.id as string, ver: ev.ver as number };
}
export function submitRequest(id: string, note: string) {
  return viaApi(() => submitDemo(id, note), () => wsPost<{ evidenceId: string; ver: number }>(`/ws/evidence-requests/${enc(id)}/submit`, { note }));
}

/* ---------------- requester actions ---------------- */
export function reassignRequest(id: string, to: ErPerson | null, reason: string, due?: string) {
  return viaApi(() => {
    const x = need(id); const why = whyCannot(x, "reassign"); if (why) throw new SodError(why);
    if (reason.trim().length < 10) throw new SodError("Give a reason of at least 10 characters.");
    if (!to) throw new SodError("Choose who should provide the evidence.");
    const a = erAssigneeBlock({ role: to.role, self: isSamePerson(to.name, me().name), name: to.name }); if (a) throw new SodError(a);
    if (isSamePerson(to.name, x.assignee)) throw new SodError(`${to.name} is already assigned.`);
    if (due && due !== x.due) { const d = erDueBlock(due, Date.now(), tz()); if (d) throw new SodError(d); const dl = deadline(due); x.due = due; x.dueAt = dl.dueAt; x.dueTime = dl.dueTime; x.notified = { reminder: null, overdue: null }; }
    else x.notified = { reminder: null, overdue: x.notified?.overdue ?? null };
    const old = x.assignee; for (const f of x.drafts) dropDemoFile(f.localId); const dropped = x.drafts.length; x.drafts = []; x.assignee = to.name;
    const from = x.status; if (x.status === "Overdue" && Date.now() < x.dueAt) x.status = x.rejection ? "Rejected" : "Open";
    x.events.push({ status: "Reassigned", at: isoNow(), by: me().name, note: `${old} → ${to.name}: ${reason.trim()}` }); if (x.status !== from) x.events.push({ status: x.status, at: isoNow(), by: me().name });
    wsLog("evidence.request.reassigned", `${id}: ${old} → ${to.name} by ${me().name}; due ${x.due}; reason: ${reason.trim()}${dropped ? `; ${dropped} unsubmitted file(s) of ${old} discarded` : ""}`, "Control");
    notifyDemo(old, `${me().name} reassigned ${x.title} to someone else. You no longer need to provide it.`, null);
    notifyDemo(to.name, `${me().name} asked you for evidence: ${x.title}, due ${x.due}.`, erPath(id));
    tellCo(x, `${me().name} reassigned ${x.title} to ${to.name}; due ${x.due}.`);
    bumpData(); return { assignee: to.name, status: x.status };
  }, () => wsPost<{ assignee: string; status: string }>(`/ws/evidence-requests/${enc(id)}/reassign`, { assigneeId: to?.id, reason, ...(due ? { due } : {}) }));
}
/** BP-019, demonstration: the requests a person still has to answer (a submitted one is with its reviewer). */
export const requestsWith = (name: string): EvRequest[] => ((DATA as any).evidenceRequests as EvRequest[]).filter((x) => ["Open", "Rejected", "Overdue"].includes(x.status) && isSamePerson(x.assignee, name));
/** Reassigned when the person is offboarded, as server/ws/offboardWork.ts does it; one the new person asked for themselves stays for its requester to reassign. */
export function reassignRequestsOf(from: string, to: string): number {
  let n = 0;
  for (const x of requestsWith(from)) {
    if (isSamePerson(x.requester, to) || coOf(x, to)) { tellRequester(x, `${from} was offboarded and cannot answer ${x.title}. Reassign the request to someone else.`, erPath(x.id)); continue; }
    for (const f of x.drafts) dropDemoFile(f.localId); x.drafts = []; x.assignee = to; x.notified = { reminder: null, overdue: x.notified?.overdue ?? null };
    x.events.push({ status: "Reassigned", at: isoNow(), by: me().name, note: `${from} → ${to}: ${from} was offboarded` }); n++;
    wsLog("evidence.request.reassigned", `${x.id}: ${from} → ${to} by ${me().name}; due ${x.due}; reason: offboarding`, "Control");
    notifyDemo(to, `${x.title}, due ${x.due}, is now yours to answer: ${from} was offboarded.`, erPath(x.id));
  }
  return n;
}
export function cancelRequest(id: string, reason: string) {
  return viaApi(() => {
    const x = need(id); const why = whyCannot(x, "cancel"); if (why) throw new SodError(why);
    if (reason.trim().length < 10) throw new SodError("Give a reason of at least 10 characters.");
    const orphan = !youOf(x).requester && orphanOf(x);
    const from = x.status; for (const f of x.drafts) dropDemoFile(f.localId); x.drafts = [];
    x.status = "Cancelled"; x.cancelled = { reason: reason.trim(), by: me().name, at: isoNow() }; x.events.push({ status: "Cancelled", at: isoNow(), by: me().name, note: reason.trim() });
    wsLog("evidence.request.cancelled", `${id}: ${from} → Cancelled by ${me().name}${orphan ? ` (company admin; engagement ${x.engagementId} no longer live)` : ""}; reason: ${reason.trim()}`, "Control");
    notifyDemo(x.assignee, `${me().name} cancelled the request for ${x.title}. You no longer need to provide it.`, erPath(id));
    tellCo(x, `${me().name} cancelled the request for ${x.title}.`);
    bumpData(); return { status: "Cancelled" };
  }, () => wsPost<{ status: string }>(`/ws/evidence-requests/${enc(id)}/cancel`, { reason }));
}
/** Decision A: a co-requester leaves the request with a reason (it stays for everyone else; the due date does not change back). */
export function withdrawFromRequest(id: string, reason: string) {
  return viaApi(() => {
    const x = need(id); const why = whyCannot(x, "withdraw"); if (why) throw new SodError(why);
    if (reason.trim().length < 10) throw new SodError("Give a reason of at least 10 characters.");
    const mine = erCoRequesters(x).find((c) => isSamePerson(c.name, me().name))!; const at = isoNow();
    mine.withdrawn = { at, reason: reason.trim() };
    x.events.push({ status: "Withdrawn", at, by: me().name, note: reason.trim() });
    wsLog("evidence.request.withdrawn", `${id}: ${me().name} withdrew as a co-requester; due ${x.due} kept; reason: ${reason.trim()}`, "Control");
    tellRequester(x, `${me().name} is no longer a co-requester of ${x.title} (${id}).`, reqPath(x));
    notifyDemo(x.assignee, `${me().name} no longer needs ${x.title}. The request stays open for ${x.requester}.`, erPath(id));
    bumpData(); return { withdrawn: true };
  }, () => wsPost<{ withdrawn: boolean }>(`/ws/evidence-requests/${enc(id)}/withdraw`, { reason }));
}
export function setReminderDays(days: number) {
  return viaApi(() => {
    if (me().base !== "admin") throw new SodError("Only a company admin can change evidence request settings.");
    if (!Number.isInteger(days) || days < ER_REMINDER.min || days > ER_REMINDER.max) throw new SodError(`Choose from ${ER_REMINDER.min} (no reminder) to ${ER_REMINDER.max} days.`);
    const before = erMeta.get().reminderDays; if (before !== days) { erMeta.set({ ...erMeta.get(), reminderDays: days }); wsLog("evidence.request.settings.changed", `Reminder before the due date: ${before} → ${days} day(s)${days === 0 ? " (off)" : ""}`, "Security"); }
    bumpData(); return { reminderDays: days };
  }, () => wsPost<{ reminderDays: number; overdueAt: ErOverdueAt }>("/ws/evidence-request-settings", { reminderDays: days }).then((r) => { erMeta.set({ ...erMeta.get(), reminderDays: r.reminderDays, overdueAt: r.overdueAt }); return r; }));
}
/** Phase 4c: when Overdue starts, for requests made (or given a new due date) from now on: "end-of-day" or a time of day "HH:MM". */
export function setOverdueAt(v: string) {
  return viaApi(() => {
    if (me().base !== "admin") throw new SodError("Only a company admin can change evidence request settings.");
    const to = erOverdueAtOf(v); if (!to) throw new SodError(ER_OVERDUE_AT_BAD);
    const before = erMeta.get().overdueAt;
    if (before !== to) { erMeta.set({ ...erMeta.get(), overdueAt: to }); wsLog("evidence.request.settings.changed", `Overdue from: ${erOverdueAtText(before)} → ${erOverdueAtText(to)} (${companyZone() ?? "UTC"}; for requests made or given a new due date from now on)`, "Security"); }
    bumpData(); return { overdueAt: to };
  }, () => wsPost<{ reminderDays: number; overdueAt: ErOverdueAt }>("/ws/evidence-request-settings", { overdueAt: v }).then((r) => { erMeta.set({ ...erMeta.get(), reminderDays: r.reminderDays, overdueAt: r.overdueAt }); return r; }));
}

/* ---------------- follow-up 3: a company admin adds an external auditor as a co-requester, or removes one an admin added ---------------- */
/** The external auditors a company admin may choose from: those with a live engagement (production: the server's list, by member id; the
 *  demonstration: the auditor personas, by name). Whether the request is inside their scope is checked when they are added. */
export function eligibleAuditors(): { id: string; name: string }[] {
  if (erCoAdminBlock(me().base)) return [];
  if (PRODUCTION) return erMeta.get().auditors ?? [];
  return ROLES.filter((r) => r.tenant && base(r.id) === "auditor" && auditorScopeFor(r.person).engagements.size > 0).map((r) => ({ id: r.person, name: r.person }));
}
/** Why the signed-in person may not add an auditor to this request (a company admin only; an open request only). The server decides again. */
export function whyCannotAddAuditor(x: EvRequest): string | null {
  return erCoAdminBlock(me().base) || (ER_LIVE.includes(x.status) ? null : `This request is already ${x.status.toLowerCase()}.`);
}
/** Whether a co-requester entry is this auditor (by member id when the server sent one, else by name). */
const isEntry = (c: { userId?: string; name: string }, who: { id: string; name: string }) => (c.userId ? c.userId === who.id : isSamePerson(c.name, who.name));
/** The eligible auditors not already on the request (its requester, or a co-requester still on it). */
export const addableAuditors = (x: EvRequest) => eligibleAuditors().filter((p) => !isSamePerson(x.requester, p.name) && !erCoRequesters(x).some((c) => isEntry(c, p)));
function addAuditorDemo(id: string, who: { id: string; name: string }, noteIn: string) {
  const adm = erCoAdminBlock(me().base); if (adm) throw new SodError(adm);
  const x = need(id); const note = noteIn.trim();
  if (note.length > ER_NOTE_MAX) throw new SodError(`A note can be at most ${ER_NOTE_MAX} characters.`);
  const role = personaRole(who.name); if (!role) throw new SodError(ER_CO_PICK);
  const s = auditorScopeFor(who.name); const inScope = erInScopeOf(s, x); const outside = inScope ? [] : erOutsideScope(s, x);
  const bad = erCoAddBlock({ status: x.status, name: who.name, auditor: role === "auditor", requester: isSamePerson(x.requester, who.name), onIt: coOf(x, who.name),
    live: s.engagements.size > 0, outside: inScope ? [] : outside.length ? outside : ["this request"] });
  if (bad) throw new SodError(bad);
  const at = isoNow(); const list = x.coRequesters ?? [];
  const prior = list.filter((c) => isSamePerson(c.name, who.name)).pop();
  const again = prior ? `; added again (${prior.removed ? "removed" : "withdrew"} earlier)` : "";
  const entry = { name: who.name, at, note, due: x.due, withdrawn: null, removed: null, added: { by: me().name, at } };
  x.coRequesters = prior ? list.map((c) => (c === prior ? entry : c)) : [...list, entry];
  x.events.push({ status: "Added", at, by: me().name, note: `${who.name} added as a co-requester${again}; due ${x.due} unchanged` });
  wsLog("evidence.request.coRequester.added", `${x.id}: ${who.name} (external auditor) added as a co-requester by ${me().name} (company admin)${again}; due ${x.due} unchanged${note ? "; with a note" : ""}`, "Control");
  notifyDemo(who.name, `${me().name} added you to the evidence request ${x.id} for ${x.title}, due ${x.due}.`, erPathFor(x.id, "auditor"));
  if (!isSamePerson(x.assignee, me().name)) notifyDemo(x.assignee, `${me().name} added ${who.name} (external auditor) as a co-requester of ${x.title}.`, erPath(x.id));
  if (!isSamePerson(x.requester, me().name)) tellRequester(x, `${me().name} added ${who.name} (external auditor) as a co-requester of your request ${x.id} for ${x.title}.`, reqPath(x));
  bumpData(); return { added: who.name, due: x.due };
}
/** A company admin adds an external auditor (from eligibleAuditors) with an optional note. The due date does not change. */
export function addAuditorToRequest(id: string, who: { id: string; name: string }, note: string) {
  return viaApi(() => addAuditorDemo(id, who, note), () => wsPost<{ added: string; due: string }>(`/ws/evidence-requests/${enc(id)}/co-requesters`, { auditorId: who.id, note }));
}
/** A company admin removes an auditor an admin added, with a reason: they no longer see the request; the due date stays. */
export function removeAuditorFromRequest(id: string, co: { userId?: string; name: string }, reason: string) {
  return viaApi(() => {
    const adm = erCoAdminBlock(me().base); if (adm) throw new SodError(adm);
    const x = need(id); const c = erCoRequesters(x).find((y) => isSamePerson(y.name, co.name)); if (!c) throw new SodError("Co-requester not found.");
    const why = erCoRemoveBlock(c); if (why) throw new SodError(why);
    if (reason.trim().length < 10) throw new SodError("Give a reason of at least 10 characters.");
    const at = isoNow(); c.removed = { by: me().name, at, reason: reason.trim() };
    x.events.push({ status: "Removed", at, by: me().name, note: `${c.name} removed as a co-requester; due ${x.due} kept: ${reason.trim()}` });
    wsLog("evidence.request.coRequester.removed", `${x.id}: ${c.name} (external auditor) removed as a co-requester by ${me().name} (company admin); due ${x.due} kept; reason: ${reason.trim()}`, "Control");
    if (auditorHears(x, c.name)) notifyDemo(c.name, `${me().name} removed you from the evidence request ${x.id} for ${x.title}. You no longer see it.`, null);
    if (!isSamePerson(x.assignee, me().name)) notifyDemo(x.assignee, `${me().name} removed ${c.name} (external auditor) from ${x.title}.`, erPath(x.id));
    if (!isSamePerson(x.requester, me().name)) tellRequester(x, `${me().name} removed ${c.name} (external auditor) from your request ${x.id} for ${x.title}.`, reqPath(x));
    bumpData(); return { removed: c.name };
  }, () => wsPost<{ removed: string }>(`/ws/evidence-requests/${enc(id)}/co-requesters/${enc(co.userId ?? "")}/remove`, { reason }));
}

/* ---------------- the evidence review (the demonstration; the server does the same in production) ---------------- */
/** Why this person may not review evidence a request produced: they are the request's assignee (on top of the contributor rule). */
export function requestReviewBlock(e: { requestIds?: string[] }, name: string = me().name): string | null {
  const x = (((DATA as any).evidenceRequests ?? []) as EvRequest[]).find((r) => (e.requestIds ?? []).includes(r.id) && isSamePerson(r.assignee, name));
  return x ? erReviewerBlock(x.id) : null;
}
/** As the server's askToShare: the company admins are asked to share it with the engagements whose auditors asked for it. */
function askToShareDemo(x: EvRequest, e: { id: string }) {
  const names: string[] = []; const waiting: string[] = [];
  for (const a of DATA.audits as any[]) {
    if (a.auditorAccess !== "granted" || a.stage === "Complete" || sharedOf(a).evidence.includes(e.id)) continue;
    const who = erWaitingAuditors(x, { id: a.id, frozen: !!a.populationsFrozen }, (w) => assignedTo(a, w.name)).map((w) => w.name); if (!who.length) continue;
    const fw = fwIdOf(a.fw); if (!erInScopeOf({ controls: new Set(sharedOf(a).controls), frameworks: new Set(fw ? [fw] : []) }, x)) continue;
    names.push(a.name); waiting.push(...who);
    for (const r of ROLES.filter((p) => p.tenant && base(p.id) === "admin" && !isSamePerson(p.person, me().name))) notifyDemo(r.person, erShareText(e, x, who.join(", "), a.name), `/ws/audits/${a.id}`);
  }
  return { names, still: (name: string) => (waiting.some((w) => isSamePerson(w, name)) ? ER_STILL_TO_SHARE : "") };
}
/** A decision on that evidence closes (Accepted) or returns (Rejected) the request it answers, and tells the people concerned. Returns the
 *  assignees it was returned to, and the engagements it is still to be shared with. */
export function onEvidenceReviewedDemo(e: { id: string; ver: number; requestIds?: string[] }, decision: "Accepted" | "Rejected", note: string): { returned: string[]; toShare: string[] } {
  const toShare = new Set<string>(); const returned: string[] = [];
  for (const x of ((DATA as any).evidenceRequests ?? []) as EvRequest[]) {
    if (!(e.requestIds ?? []).includes(x.id) || x.status !== "Submitted" || x.submissions[x.submissions.length - 1]?.evidenceId !== e.id) continue;
    const by = me().name; const at = isoNow();
    if (decision === "Accepted") {
      x.status = "Accepted"; x.rejection = null; x.events.push({ status: "Accepted", at, by });
      // BP-013: what an engagement-level request produced is shared with its engagement now (a completed one is locked; BP-002: frozen populations take only what an auditor asked for)
      let shared = ""; let notShared = "";
      if (x.engagementId) {
        const r = addSharedDemo(x.engagementId, "evidence", e.id, `shared with the engagement when ${by} accepted it for evidence request ${x.id}`, erAuditorAsked(x, x.engagementId, () => false));
        const why = r === "full" ? "it shares the most evidence allowed" : r === "frozen" ? "its populations are frozen and no auditor asked for it" : "the engagement is complete";
        shared = r === "added" || r === "already" ? `; shared with ${x.engagementId}` : `; not shared with ${x.engagementId} (${why})`;
        if (r !== "added" && r !== "already") {
          notShared = ` It was not shared with ${x.engagementId}: ${why}.`;
          if (x.byAuditor) { // told to the reviewer (the demonstration's engagements keep no creator), never to the auditor
            notifyDemo(by, `Evidence ${e.id} for ${x.title}, which the auditor ${x.requester} asked for, was accepted.${notShared}`, `/ws/evidence/${e.id}`); notShared = r === "full" ? ER_STILL_TO_SHARE : "";
          }
        }
      }
      const { names, still } = askToShareDemo(x, e); for (const n of names) toShare.add(n);
      wsLog("evidence.request.accepted", `${x.id}: ${e.id} v${e.ver} accepted by ${by}; request closed${shared}`, "Control");
      notifyDemo(x.assignee, `Accepted: your evidence for ${x.title}. The request is closed.`, erPath(x.id));
      if (!isSamePerson(x.requester, by)) tellRequester(x, `${by} accepted the evidence for ${x.title}. The request is closed.${notShared}${still(x.requester)}`, reqPath(x));
      tellCo(x, `${by} accepted the evidence for ${x.title}. The request is closed.`, still);
    } else {
      x.status = "Rejected"; returned.push(x.assignee); x.rejection = { reason: note, by, at, evidenceId: e.id }; x.events.push({ status: "Rejected", at, by, note });
      wsLog("evidence.request.returned", `${x.id}: ${e.id} v${e.ver} returned to ${x.assignee} by ${by}: ${note}`, "Control");
      notifyDemo(x.assignee, `Returned: ${x.title} needs changes. Read the reviewer's reason, then submit again.`, erPath(x.id));
      if (!isSamePerson(x.requester, by)) tellRequester(x, `${by} returned the evidence for ${x.title} to ${x.assignee}.`, reqPath(x));
      tellCo(x, `${by} returned the evidence for ${x.title} to ${x.assignee}.`);
    }
  }
  return { returned, toShare: [...toShare] };
}
/** A day as the date input expects it (the viewer's own day), `days` ahead. */
export const dayAhead = (days: number) => localDayOf(Date.now() + days * 86_400_000, tz());
/** Why a due date is refused, from the viewer's own day (the server checks it again with the zone the request carries). */
export const dueProblem = (due: string) => erDueBlock(due, Date.now(), tz());
export { ER_ID };
