/* Evidence requests (WS4) in the browser, shared by Controls, Frameworks, Evidence and My Work. Contract: docs/security/SOD_MATRIX.md section
 * 20. Production (API mode): every call goes to the server (server/ws/evidenceRequests.ts), which decides and audits; the workspace then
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
import {
  ER_ASSIGNEE_ROLES, ER_ID, ER_LIBRARY_ROLES, ER_REMINDER, ER_TYPES_BAD, ER_VIEW_ROLES, erAssigneeBlock, erCancelBlock, erDueBlock, erEvidenceType, erInstructionsBlock,
  erPath, erReassignBlock, erReminderNow, erRequestBlock, erReviewerBlock, erStatusNow, erSubmitBlock, erTitle, erTypeBlock, erTypesOf, erUploadBlock, type ErStatus,
} from "@/lib/evidenceRequests";
import { endOfLocalDay, localDayOf } from "@/lib/rulesWs";
import { effectiveZone } from "@/lib/timeZone";
import { viaApi } from "./http";
import { wsPost, wsUpload } from "./ws";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface ErFile { id: string; name: string; size: string; by: string; at: string; can?: { view: boolean; download: boolean }; localId?: string }
export interface EvRequest {
  id: string; title: string; controlId: string | null; controlTitle: string | null; fw: string | null; ref: string | null;
  requester: string; assignee: string; requesterId?: string; assigneeId?: string; due: string; dueAt: number; instructions: string; types: string[]; status: ErStatus;
  evidenceIds: string[]; drafts: ErFile[];
  submissions: { n: number; at: string; by: string; evidenceId: string; ver: number; files: ErFile[]; note: string }[];
  rejection: { reason: string; by: string; at: string; evidenceId: string } | null; cancelled: { reason: string; by: string; at: string } | null;
  events: { status: string; at: string; by: string; note?: string }[]; you?: { requester: boolean; assignee: boolean; library: boolean };
  /** the demonstration: when the reminder and the overdue notice were sent (once each per due date) */ notified?: { reminder: number | null; overdue: number | null };
  _v?: number; _stamps?: unknown;
}
/** The company's reminder setting (days before the due date), as the server last sent it. */
export const erMeta = createStore<{ reminderDays: number }>({ reminderDays: ER_REMINDER.default });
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
  const list = PRODUCTION ? members : ROLES.filter((r) => r.tenant && r.spaces.includes("ws")).map((r) => ({ id: r.person, name: r.person, role: base(r.id) }));
  return list.filter((p) => (ER_ASSIGNEE_ROLES as readonly string[]).includes(base(p.role)) && !isSamePerson(p.name, me().name)).sort((a, b) => a.name.localeCompare(b.name));
}
export const whyCannotRequest = (): string | null => erRequestBlock(me().base);
export const canViewRequests = (role: string = me().roleId): boolean => (ER_VIEW_ROLES as readonly string[]).includes(base(role));
export const inLibrary = (role: string = me().roleId): boolean => (ER_LIBRARY_ROLES as readonly string[]).includes(base(role));
/** The requests this person sees: the Evidence library all of them, anyone else theirs (the server sends only those in production). */
export function visibleRequests(): EvRequest[] {
  if (!canViewRequests()) return [];
  sweepDemo();
  const all = (DATA as any).evidenceRequests as EvRequest[];
  if (PRODUCTION || inLibrary()) return all;
  return all.filter((x) => isSamePerson(x.assignee, me().name) || isSamePerson(x.requester, me().name));
}
export const findRequest = (id: string): EvRequest | undefined => visibleRequests().find((x) => x.id === id);
export const youOf = (x: EvRequest) => x.you ?? { requester: isSamePerson(x.requester, me().name), assignee: isSamePerson(x.assignee, me().name), library: inLibrary() };
/** What the person may do on a request (the server decides again). */
export function whyCannot(x: EvRequest, what: "upload" | "submit" | "reassign" | "cancel"): string | null {
  const y = youOf(x);
  if (what === "upload") return erUploadBlock({ status: x.status, assignee: y.assignee, files: x.drafts.length });
  if (what === "submit") return erSubmitBlock({ status: x.status, assignee: y.assignee, files: x.drafts.length });
  if (what === "reassign") return erReassignBlock({ status: x.status, requester: y.requester, role: me().base });
  return erCancelBlock({ status: x.status, requester: y.requester, role: me().base });
}
/** The demonstration's own files of a request for this person: the library all of them, the assignee their own. */
const mineOnly = (x: EvRequest) => (inLibrary() ? x : { ...x, drafts: x.drafts.filter((f) => isSamePerson(f.by, me().name)), submissions: x.submissions.filter((s) => isSamePerson(s.by, me().name)) });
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
        for (const who of new Set([x.requester, controlOwner(x.controlId) ?? x.requester])) notifyDemo(who, `Overdue: ${x.assignee} has not submitted ${x.title} (due ${x.due}).`, erPath(x.id));
        notifyDemo(x.assignee, `Overdue: ${x.title}, due ${x.due}. Upload and submit the evidence.`, erPath(x.id));
      }
    } else if (erReminderNow(x, now, days)) {
      x.notified.reminder = now;
      wsLog("evidence.request.reminder.sent", `${x.id}: due ${x.due}; reminder ${days} day${days === 1 ? "" : "s"} before`, "Control", "System");
      notifyDemo(x.assignee, `Reminder: ${x.title} is due ${x.due}.`, erPath(x.id));
    }
  }
}

/* ---------------- requesting ---------------- */
export interface NewRequestInput { controlId?: string | null; fw?: string | null; ref?: string | null; assignee: ErPerson | null; due: string; instructions: string; types: string[] }
function checkInput(i: NewRequestInput) {
  const bad = erRequestBlock(me().base); if (bad) throw new SodError(bad);
  if (!i.controlId && !(i.fw && i.ref)) throw new SodError("Choose the control or the framework requirement the evidence is for.");
  if (!i.assignee) throw new SodError("Choose who should provide the evidence.");
  const a = erAssigneeBlock({ role: i.assignee.role, self: isSamePerson(i.assignee.name, me().name), name: i.assignee.name }); if (a) throw new SodError(a);
  const d = erDueBlock(i.due, Date.now(), tz()); if (d) throw new SodError(d);
  const ins = erInstructionsBlock(i.instructions); if (ins) throw new SodError(ins);
  if (!erTypesOf(i.types)) throw new SodError(ER_TYPES_BAD);
}
function createDemo(i: NewRequestInput): { id: string } {
  checkInput(i);
  const list = (DATA as any).evidenceRequests as EvRequest[]; const who = i.assignee!;
  const c = i.controlId ? DATA.controls.find((x: any) => x.id === i.controlId) : null;
  if (i.controlId && !c) throw new SodError("Control not found.");
  const live = list.find((x) => ["Open", "Submitted", "Rejected", "Overdue"].includes(x.status) && isSamePerson(x.assignee, who.name) && x.controlId === (i.controlId ?? null) && (i.controlId ? true : x.fw === i.fw && x.ref === i.ref));
  if (live) throw new SodError(`${who.name} already has an open request for this evidence (${live.id}).`);
  let n = list.length + 1; while (list.some((x) => x.id === `ER-${n}`)) n++;
  const id = `ER-${n}`; const fw = (DATA.frameworks as any[]).find((f) => f.id === i.fw);
  const x: EvRequest = { id, title: erTitle({ controlId: i.controlId, controlTitle: c?.title ?? null, fw: i.fw, ref: i.ref, fwName: fw?.name }), controlId: i.controlId ?? null, controlTitle: c?.title ?? null,
    fw: i.fw && i.ref ? i.fw : null, ref: i.fw && i.ref ? i.ref : null, requester: me().name, assignee: who.name, due: i.due, dueAt: endOfLocalDay(i.due, tz()), instructions: i.instructions.trim(), types: erTypesOf(i.types)!,
    status: "Open", evidenceIds: [], drafts: [], submissions: [], rejection: null, cancelled: null, events: [{ status: "Open", at: isoNow(), by: me().name }], notified: { reminder: null, overdue: null } };
  list.unshift(x);
  wsLog("evidence.request.created", `${id}: ${x.title}; assigned to ${who.name} by ${me().name}; due ${x.due}${x.types.length ? `; expects ${x.types.join(", ")}` : ""}`, "Control");
  notifyDemo(who.name, `${me().name} asked you for evidence: ${x.title}, due ${x.due}.`, erPath(id));
  bumpData();
  return { id };
}
/** One request (a control and/or a framework requirement). */
export function requestEvidence(i: NewRequestInput) {
  return viaApi(() => createDemo(i), () => wsPost<{ id: string }>("/ws/evidence-requests", { controlId: i.controlId ?? undefined, fw: i.fw ?? undefined, ref: i.ref ?? undefined, assigneeId: i.assignee?.id, due: i.due, instructions: i.instructions, types: i.types }));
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
  const note = noteIn.trim().slice(0, 500); const at = isoNow(); const who = me().name; const files = x.drafts; x.drafts = [];
  const prev = x.evidenceIds.length ? DATA.evidence.find((e: any) => e.id === x.evidenceIds[x.evidenceIds.length - 1]) : null;
  let ev: any;
  if (prev) {
    ev = prev; const earlier = new Set(x.submissions.flatMap((s) => s.files.map((f) => f.id))); const from = ev.ver;
    for (const f of ev.attachments.filter((a: any) => earlier.has(a.localId ?? a.id))) (ev.retained ??= []).push({ ...f, ver: from, removedInVer: from + 1, removedAt: at, removedBy: who, note: `Replaced when ${id} was submitted again` });
    ev.attachments = [...ev.attachments.filter((a: any) => !earlier.has(a.localId ?? a.id)), ...files.map((f) => ({ name: f.name, size: f.size, by: who, localId: f.localId }))];
    ev.ver = from + 1; ev.updated = at; ev.history.push({ ver: ev.ver, at, by: who, note: `Submitted again for ${id}${note ? `: ${note}` : ""}` });
    if (x.controlId && !(ev.controls ?? []).includes(x.controlId)) ev.controls = [...(ev.controls ?? []), x.controlId];
    if (ev.review?.status !== "Pending review") { wsLog("evidence.review.reset", `${ev.id} v${ev.ver}: ${ev.review?.status} → Pending review after a new submission for ${id}`, "Control"); ev.review = { status: "Pending review" }; }
    wsLog("evidence.version.created", `${ev.id} v${ev.ver} by ${who} for evidence request ${id}`, "Control");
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
  const ok = (name?: string) => !!name && !contributors.some((c: string) => isSamePerson(c, name)) && !isSamePerson(name, x.assignee);
  if (!ok(ev.reviewer?.name) && ok(x.requester)) { ev.reviewer = { name: x.requester, at, by: who }; wsLog("evidence.reviewer.assigned", `${ev.id} v${ev.ver}: ${x.requester} (the requester of ${id})`, "Control"); }
  const from = x.status; x.status = "Submitted"; x.evidenceIds = [...new Set([...x.evidenceIds, ev.id])];
  x.submissions.push({ n: x.submissions.length + 1, at, by: who, evidenceId: ev.id, ver: ev.ver, files: files.map((f) => ({ ...f })), note });
  x.events.push({ status: "Submitted", at, by: who, ...(note ? { note } : {}) });
  wsLog("evidence.request.submitted", `${id}: ${from} → Submitted by ${who}; ${files.length} file${files.length === 1 ? "" : "s"} as ${ev.id} v${ev.ver}, waiting for review`, "Control");
  notifyDemo(x.requester, `${who} submitted evidence for ${x.title} (${ev.id}). It is waiting for review.`, `/ws/evidence/${ev.id}`);
  if (ev.reviewer?.name && !isSamePerson(ev.reviewer.name, x.requester)) notifyDemo(ev.reviewer.name, `${who} submitted evidence ${ev.id} for ${x.title}. Review it.`, `/ws/evidence/${ev.id}`);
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
    if (due && due !== x.due) { const d = erDueBlock(due, Date.now(), tz()); if (d) throw new SodError(d); x.due = due; x.dueAt = endOfLocalDay(due, tz()); x.notified = { reminder: null, overdue: null }; }
    else x.notified = { reminder: null, overdue: x.notified?.overdue ?? null };
    const old = x.assignee; for (const f of x.drafts) dropDemoFile(f.localId); const dropped = x.drafts.length; x.drafts = []; x.assignee = to.name;
    const from = x.status; if (x.status === "Overdue" && Date.now() < x.dueAt) x.status = x.rejection ? "Rejected" : "Open";
    x.events.push({ status: "Reassigned", at: isoNow(), by: me().name, note: `${old} → ${to.name}: ${reason.trim()}` }); if (x.status !== from) x.events.push({ status: x.status, at: isoNow(), by: me().name });
    wsLog("evidence.request.reassigned", `${id}: ${old} → ${to.name} by ${me().name}; due ${x.due}; reason: ${reason.trim()}${dropped ? `; ${dropped} unsubmitted file(s) of ${old} discarded` : ""}`, "Control");
    notifyDemo(old, `${me().name} reassigned ${x.title} to someone else. You no longer need to provide it.`, null);
    notifyDemo(to.name, `${me().name} asked you for evidence: ${x.title}, due ${x.due}.`, erPath(id));
    bumpData(); return { assignee: to.name, status: x.status };
  }, () => wsPost<{ assignee: string; status: string }>(`/ws/evidence-requests/${enc(id)}/reassign`, { assigneeId: to?.id, reason, ...(due ? { due } : {}) }));
}
export function cancelRequest(id: string, reason: string) {
  return viaApi(() => {
    const x = need(id); const why = whyCannot(x, "cancel"); if (why) throw new SodError(why);
    if (reason.trim().length < 10) throw new SodError("Give a reason of at least 10 characters.");
    const from = x.status; for (const f of x.drafts) dropDemoFile(f.localId); x.drafts = [];
    x.status = "Cancelled"; x.cancelled = { reason: reason.trim(), by: me().name, at: isoNow() }; x.events.push({ status: "Cancelled", at: isoNow(), by: me().name, note: reason.trim() });
    wsLog("evidence.request.cancelled", `${id}: ${from} → Cancelled by ${me().name}; reason: ${reason.trim()}`, "Control");
    notifyDemo(x.assignee, `${me().name} cancelled the request for ${x.title}. You no longer need to provide it.`, erPath(id));
    bumpData(); return { status: "Cancelled" };
  }, () => wsPost<{ status: string }>(`/ws/evidence-requests/${enc(id)}/cancel`, { reason }));
}
export function setReminderDays(days: number) {
  return viaApi(() => {
    if (me().base !== "admin") throw new SodError("Only a company admin can change evidence request reminders.");
    if (!Number.isInteger(days) || days < ER_REMINDER.min || days > ER_REMINDER.max) throw new SodError(`Choose from ${ER_REMINDER.min} (no reminder) to ${ER_REMINDER.max} days.`);
    const before = erMeta.get().reminderDays; if (before !== days) { erMeta.set({ reminderDays: days }); wsLog("evidence.request.settings.changed", `Reminder before the due date: ${before} → ${days} day(s)${days === 0 ? " (off)" : ""}`, "Security"); }
    bumpData(); return { reminderDays: days };
  }, () => wsPost<{ reminderDays: number }>("/ws/evidence-request-settings", { reminderDays: days }).then((r) => { erMeta.set({ reminderDays: r.reminderDays }); return r; }));
}

/* ---------------- the evidence review (the demonstration; the server does the same in production) ---------------- */
/** Why this person may not review evidence a request produced: they are the request's assignee (on top of the contributor rule). */
export function requestReviewBlock(e: { requestIds?: string[] }, name: string = me().name): string | null {
  const x = (((DATA as any).evidenceRequests ?? []) as EvRequest[]).find((r) => (e.requestIds ?? []).includes(r.id) && isSamePerson(r.assignee, name));
  return x ? erReviewerBlock(x.id) : null;
}
/** A decision on that evidence closes (Accepted) or returns (Rejected) the request it answers, and tells the people concerned. */
export function onEvidenceReviewedDemo(e: { id: string; ver: number; requestIds?: string[] }, decision: "Accepted" | "Rejected", note: string) {
  for (const x of ((DATA as any).evidenceRequests ?? []) as EvRequest[]) {
    if (!(e.requestIds ?? []).includes(x.id) || x.status !== "Submitted" || x.submissions[x.submissions.length - 1]?.evidenceId !== e.id) continue;
    const by = me().name; const at = isoNow();
    if (decision === "Accepted") {
      x.status = "Accepted"; x.rejection = null; x.events.push({ status: "Accepted", at, by });
      wsLog("evidence.request.accepted", `${x.id}: ${e.id} v${e.ver} accepted by ${by}; request closed`, "Control");
      notifyDemo(x.assignee, `Accepted: your evidence for ${x.title}. The request is closed.`, erPath(x.id));
      if (!isSamePerson(x.requester, by)) notifyDemo(x.requester, `${by} accepted the evidence for ${x.title}. The request is closed.`, erPath(x.id));
    } else {
      x.status = "Rejected"; x.rejection = { reason: note, by, at, evidenceId: e.id }; x.events.push({ status: "Rejected", at, by, note });
      wsLog("evidence.request.returned", `${x.id}: ${e.id} v${e.ver} returned to ${x.assignee} by ${by}: ${note}`, "Control");
      notifyDemo(x.assignee, `Returned: ${x.title} needs changes. Read the reviewer's reason, then submit again.`, erPath(x.id));
      if (!isSamePerson(x.requester, by)) notifyDemo(x.requester, `${by} returned the evidence for ${x.title} to ${x.assignee}.`, erPath(x.id));
    }
  }
}
/** A day as the date input expects it (the viewer's own day), `days` ahead. */
export const dayAhead = (days: number) => localDayOf(Date.now() + days * 86_400_000, tz());
/** Why a due date is refused, from the viewer's own day (the server checks it again with the zone the request carries). */
export const dueProblem = (due: string) => erDueBlock(due, Date.now(), tz());
export { ER_ID };
