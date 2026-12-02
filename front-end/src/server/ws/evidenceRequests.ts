/* Server-only. Evidence requests (WS4, phase 4): request → assign → notify → upload → review. A request is a workspace record (kind
   evidence-request, no new table). The rules are shared with the screens (lib/evidenceRequests.ts); this module decides. Deny by default:
   - Requesting: a company admin or owner, about a control and/or a framework requirement of the company, from an active member whose role has
     My Work (never themselves), with a due date (today to a year ahead), instructions and optionally the expected file types (from the
     evidence allowlist). The assignee is told in the app and by email; the email holds only the title, the due date and the link.
   - Who sees a request: company admins and owners (the Evidence library) every request; anyone else only the requests assigned to them (or
     that they asked for), and only their OWN uploads in them. Another company's request, or one the person may not see, is "not found". The
     file endpoint (GET files/evidence-request/...) applies the same rule.
   - Answering: only the current assignee, while the request waits for them (Open, returned or Overdue): files are checked by the platform's
     upload check (WS5) and against the expected types, kept as drafts, and submitted with an optional note. The first submission creates the
     evidence (collected by the assignee, linked to the control and the request); a resubmission makes a new version of it (the files of the
     earlier submission stay in its version history, as WS10 keeps removed files). The evidence waits for review and the requester becomes its
     reviewer unless they contributed to it; the requester is told.
   - Review: on the evidence itself (POST ws/evidence/<id>/review) with the existing evidence rules (never a contributor); in addition the
     request's assignee never reviews it. Accepting closes the request (Accepted); returning it needs the reviewer's note (at least 10
     characters), sends the request back to its assignee (Rejected, "returned") and tells them; they may submit again.
   - The requester may reassign (to another eligible member, with a reason; the old and the new assignee are told; drafts of the old assignee
     are discarded) or cancel (with a reason; the assignee is told) while the request is not finished.
   - Reminders and escalation: a reminder to the assignee a number of days before the due date (company setting, default 2; 0 switches it
     off); once the due date has passed, a request waiting for its assignee becomes Overdue and its requester and control owner are told.
     Each stage is sent once per request and due date (stamped on the record in the same unit of work as the notice). The protected job
     (GET or POST /api/cron/reminders, CRON_SECRET) runs it for every company; until it is scheduled hourly the daily purge job runs it too,
     and every read of the requests runs it for the reader's company, so a status on screen is never stale.
   Every change is audited (evidence.request.*), with the record, the changes and the server's time. */
import { randomUUID } from "node:crypto";
import {
  ER_ID, ER_NOTE_MAX, ER_REMINDER, ER_TYPES_BAD, ER_VIEW_ROLES, erAssigneeBlock, erCancelBlock, erDueBlock, erEvidenceType, erInstructionsBlock,
  erLibrary, erPath, erReassignBlock, erReminderDays, erReminderNow, erRequestBlock, erSubmitBlock, erTitle, erTypeBlock, erTypesOf, erUploadBlock,
  type ErStatus,
} from "@/lib/evidenceRequests";
import { endOfLocalDay } from "@/lib/rulesWs";
import { reasonBlock } from "@/lib/rules";
import { fileCan } from "@/lib/fileAccess";
import { uploadLimitBytes } from "@/lib/uploadPolicy";
import type { Res } from "../core";
import type { Deps } from "../types";
import { logFailure } from "../errors";
import { sendMail } from "../mail";
import { cronAuthorized, cronSecretOf } from "../purge";
import { acceptUpload, uploadLimitMb } from "../upload";
import type { FileSurfaceDef } from "../files/routes";
import { invalid, missing, ok, refuse, str, txt, wsRoute, type WsHelpers } from "./common";
import { LIB_FRAMEWORKS, LIB_REQS } from "./catalogue";
import { assertNotFrozen } from "./audits";
import { companyZoneIn } from "./timezone";
import { isoUtc, WsConflict, WsRefused, type Actor, type WsTx } from "./store";
import type { Attachment, Evidence } from "./evidence";
import type { Control, FwCustom } from "./assurance";

export const ER_KIND = "evidence-request";
const SETTINGS = { kind: "company-settings", id: "evidence-requests" };
const CAT = "Control";

export interface ErSubmission { n: number; at: string; by: string; byId: string; evidenceId: string; ver: number; files: { id: string; name: string }[]; note: string }
export interface EvidenceRequest {
  id: string; title: string;
  controlId: string | null; controlTitle: string | null; fw: string | null; ref: string | null;
  requester: string; requesterId: string; assignee: string; assigneeId: string;
  /** the due day (YYYY-MM-DD) and its end in the company's time zone (UTC when it has none), when the request becomes Overdue */
  due: string; dueAt: number;
  instructions: string; types: string[];
  status: ErStatus;
  evidenceIds: string[];
  /** files uploaded by the assignee and not submitted yet (storage paths stay on the server) */
  drafts: Attachment[];
  submissions: ErSubmission[];
  rejection: { reason: string; by: string; byId: string; at: string; evidenceId: string } | null;
  cancelled: { reason: string; by: string; byId: string; at: string } | null;
  /** every status change and reassignment, with the server's time */
  events: { status: ErStatus | "Reassigned"; at: string; by: string; note?: string }[];
  /** the reminder and the overdue notice, once each per due date (the time they were sent) */
  notified: { reminder: number | null; overdue: number | null };
}
interface ErSettings { reminderDays: number; changedBy?: string; changedAt?: number }
interface Person { id: string; name: string; role: string; email: string }
interface Mail { to: string; stage: "assigned" | "reminder" | "overdue"; title: string; due: string; id: string }

const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;
const sees = (a: { id: string; role: string }, x: EvidenceRequest) => erLibrary(a.role) || x.assigneeId === a.id || x.requesterId === a.id;
const viewRole = (role: string) => (ER_VIEW_ROLES as readonly string[]).includes(role);
/** The company's active members, with their email (for the request emails). */
async function peopleOf(d: Deps, a: Actor): Promise<Map<string, Person>> {
  return new Map((await d.dir.members(a.tenantId, a.id, "Active")).map((m) => [m.userId, { id: m.userId, name: m.person, role: m.role, email: m.email }]));
}
export async function reminderDaysIn(t: WsTx): Promise<number> { return erReminderDays((await t.get<ErSettings>(SETTINGS.kind, SETTINGS.id))?.data.reminderDays); }
async function request(t: WsTx, a: Actor, id: string) {
  const rec = ER_ID.test(id) ? await t.get<EvidenceRequest>(ER_KIND, id) : null;
  if (!rec || !sees(a, rec.data)) missing("Evidence request");
  return rec!;
}
/** Emails after the change committed: only the title, the due date and the link. A failure never undoes the change (mail.ts). */
async function sendAll(d: Deps, tenantId: string, mails: Mail[], actor: string, ip: string) {
  for (const m of mails) await sendMail(d, m.to, { t: "evidence-request", stage: m.stage, title: m.title, due: m.due, link: `${d.site.origin}${erPath(m.id)}` }, { tenantId, actor, ip }).catch(() => undefined);
}

/** Overdue and reminders for one company, in one unit of work. Returns the emails to send once it has committed. */
async function sweepIn(t: WsTx, people: Map<string, Person>): Promise<{ mails: Mail[]; overdue: number; reminders: number }> {
  const days = await reminderDaysIn(t); const mails: Mail[] = []; let overdue = 0, reminders = 0;
  for (const rec of await t.list<EvidenceRequest>(ER_KIND)) {
    const x = rec.data; if (x.status !== "Open" && x.status !== "Rejected") continue;
    if (t.now >= x.dueAt) {
      const from = x.status; x.status = "Overdue"; x.events.push({ status: "Overdue", at: isoUtc(t.now), by: "System" });
      const first = !x.notified.overdue; if (first) x.notified.overdue = t.now;
      await t.update(ER_KIND, x.id, x, rec.version); overdue++;
      await t.audit("evidence.request.overdue", `${x.id}: ${from} → Overdue; due ${x.due}${first ? "; requester and control owner told" : ""}`, CAT, true, { record: { kind: ER_KIND, id: x.id } });
      if (!first) continue;
      const ownerId = x.controlId ? (await t.get<Control>("control", x.controlId))?.data.ownerId ?? null : null;
      for (const uid of new Set([x.requesterId, ownerId, x.assigneeId].filter((v): v is string => !!v))) {
        const p = people.get(uid); if (!p) continue; // only active members
        const link = sees(p, x) ? erPath(x.id) : undefined;
        await t.notify(uid, uid === x.assigneeId ? `Overdue: ${x.title}, due ${x.due}. Upload and submit the evidence.` : `Overdue: ${x.assignee} has not submitted ${x.title} (due ${x.due}).`, link);
        if (uid !== x.assigneeId && p.email) mails.push({ to: p.email, stage: "overdue", title: x.title, due: x.due, id: x.id });
      }
      continue;
    }
    if (erReminderNow(x, t.now, days)) {
      x.notified.reminder = t.now; await t.update(ER_KIND, x.id, x, rec.version); reminders++;
      await t.audit("evidence.request.reminder.sent", `${x.id}: due ${x.due}; reminder ${days} day${days === 1 ? "" : "s"} before`, CAT, true, { record: { kind: ER_KIND, id: x.id } });
      const p = people.get(x.assigneeId); if (!p) continue;
      await t.notify(p.id, `Reminder: ${x.title} is due ${x.due}.`, erPath(x.id));
      if (p.email) mails.push({ to: p.email, stage: "reminder", title: x.title, due: x.due, id: x.id });
    }
  }
  return { mails, overdue, reminders };
}
/** Runs the overdue and reminder sweep for the actor's company. A conflict with someone else's change at the same moment is left for the next
 *  read or run (nothing is sent twice: the notice is queued in the same unit of work that stamps the stage). */
async function sweep(d: Deps, a: Actor) {
  const people = await peopleOf(d, a);
  try {
    const r = await d.ws.tx(a, d.now(), (t) => sweepIn(t, people));
    await sendAll(d, a.tenantId, r.mails, "System", "system");
    return r;
  } catch (e) { if (e instanceof WsConflict) return { mails: [], overdue: 0, reminders: 0 }; throw e; }
}
/** The reminder job: every company with requests waiting for their assignee (0027), each in its own context. */
export async function runReminders(d: Deps) {
  const tenants = await d.plat.evidenceRequestTenants();
  let overdue = 0, reminders = 0, failed = 0;
  for (const tenantId of tenants) {
    const sys: Actor = { id: "", name: "System", role: "system", tenantId, ip: "system" };
    try { const r = await sweep(d, sys); overdue += r.overdue; reminders += r.reminders; } catch (e) { failed++; logFailure("cron/reminders", e); }
  }
  return { companies: tenants.length, overdue, reminders, failed };
}
/** GET or POST /api/cron/reminders: the scheduled job, authenticated by CRON_SECRET only (as the purge job); safe to run hourly. */
export async function cronReminders(d: Deps, r: { headers: Record<string, string | undefined> }): Promise<Res> {
  const secret = cronSecretOf(d);
  if (secret.length < 32) return { status: 503, body: { error: "The reminder job is not configured." } };
  if (!cronAuthorized(r.headers.authorization, secret)) return { status: 403, body: { error: "Not permitted." } };
  return { status: 200, body: await runReminders(d) };
}

/** The request as this person may see it: the Evidence library sees everything; anyone else their own uploads only, and no member ids. */
function view(x: EvidenceRequest & { _v?: number; _stamps?: unknown }, a: Actor) {
  const lib = erLibrary(a.role); const can = fileCan("evidence-request", a.role);
  const mine = (byId: string) => lib || byId === a.id;
  const subs = x.submissions.filter((s) => mine(s.byId));
  return {
    id: x.id, title: x.title, controlId: x.controlId, controlTitle: x.controlTitle, fw: x.fw, ref: x.ref, requester: x.requester, assignee: x.assignee,
    ...(lib ? { requesterId: x.requesterId, assigneeId: x.assigneeId } : {}),
    due: x.due, dueAt: x.dueAt, instructions: x.instructions, types: x.types, status: x.status,
    evidenceIds: lib ? x.evidenceIds : [...new Set(subs.map((s) => s.evidenceId))],
    drafts: x.drafts.filter((f) => mine(f.byId)).map((f) => ({ id: f.id, name: f.name, size: f.size, by: f.by, at: f.at, type: f.type, scan: f.scan, can })),
    submissions: subs.map((s) => ({ n: s.n, at: s.at, by: s.by, evidenceId: s.evidenceId, ver: s.ver, files: s.files.map((f) => ({ ...f, can })), note: s.note, ...(lib ? { byId: s.byId } : {}) })),
    rejection: x.rejection ? { reason: x.rejection.reason, by: x.rejection.by, at: x.rejection.at, evidenceId: x.rejection.evidenceId } : null,
    cancelled: x.cancelled ? { reason: x.cancelled.reason, by: x.cancelled.by, at: x.cancelled.at } : null,
    events: x.events, you: { requester: x.requesterId === a.id, assignee: x.assigneeId === a.id, library: lib },
    _v: x._v, _stamps: x._stamps,
  };
}

/** The requirement named (a catalogue framework's, or a custom framework's), or a refusal. */
async function requirementOf(t: WsTx, fw: string, ref: string): Promise<string> {
  const lib = LIB_FRAMEWORKS.find((f) => f.id === fw);
  if (lib) { if (!(LIB_REQS[fw]?.r ?? []).some((q) => q[0] === ref)) invalid("Requirement not found."); return lib.name; }
  const custom = await t.get<FwCustom>("fw-custom", fw); if (!custom) invalid("Framework not found.");
  if (!custom!.data.reqs.some((q) => q[0] === ref)) invalid("Requirement not found.");
  return custom!.data.name;
}

export interface NewRequest { controlId?: unknown; fw?: unknown; ref?: unknown; assigneeId?: unknown; due?: unknown; instructions?: unknown; types?: unknown }
/** Creates one request (also the Controls bulk action, through POST ws/controls/<id>/evidence-request). */
export async function createRequest(d: Deps, me: Actor, b: NewRequest): Promise<Res> {
  refuse(erRequestBlock(me.role));
  const controlId = str(b.controlId, 40) || null; const fw = str(b.fw, 80) || null; const ref = txt(b.ref, 40) || null;
  if (!controlId && !(fw && ref)) invalid("Choose the control or the framework requirement the evidence is for.");
  const instructions = txt(b.instructions, 2100); const bad = erInstructionsBlock(instructions); if (bad) invalid(bad);
  const types = erTypesOf(b.types); if (!types) invalid(ER_TYPES_BAD);
  const dueBad = erDueBlock(b.due, d.now(), me.tz); if (dueBad) invalid(dueBad);
  const due = String(b.due);
  const people = await peopleOf(d, me);
  const to = people.get(str(b.assigneeId, 100)) ?? invalid("Choose who should provide the evidence: an active member of your company.");
  refuse(erAssigneeBlock({ role: to.role, self: to.id === me.id, name: to.name }));
  const out = await d.ws.tx(me, d.now(), async (t) => {
    let controlTitle: string | null = null; let fwName: string | null = null;
    if (controlId) { const c = await t.get<Control>("control", controlId); if (!c) missing("Control"); controlTitle = c!.data.title; }
    if (fw && ref) fwName = await requirementOf(t, fw, ref);
    const live = (await t.list<EvidenceRequest>(ER_KIND)).map((x) => x.data).find((x) => ["Open", "Submitted", "Rejected", "Overdue"].includes(x.status) && x.assigneeId === to.id
      && x.controlId === controlId && (controlId ? true : x.fw === fw && x.ref === ref));
    if (live) invalid(`${to.name} already has an open request for this evidence (${live.id}).`);
    const id = `ER-${await t.next(ER_KIND, 0)}`; const at = isoUtc(t.now);
    const zone = (await companyZoneIn(t)) ?? undefined;
    const x: EvidenceRequest = {
      id, title: erTitle({ controlId, controlTitle, fw, ref, fwName }), controlId, controlTitle, fw: fw && ref ? fw : null, ref: fw && ref ? ref : null,
      requester: me.name, requesterId: me.id, assignee: to.name, assigneeId: to.id, due, dueAt: endOfLocalDay(due, zone), instructions, types, status: "Open",
      evidenceIds: [], drafts: [], submissions: [], rejection: null, cancelled: null, events: [{ status: "Open", at, by: me.name }], notified: { reminder: null, overdue: null },
    };
    await t.insert(ER_KIND, id, x);
    await t.audit("evidence.request.created", `${id}: ${x.title}; assigned to ${to.name} by ${me.name}; due ${due}${types.length ? `; expects ${types.join(", ")}` : ""}`, CAT);
    await t.notify(to.id, `${me.name} asked you for evidence: ${x.title}, due ${due}.`, erPath(id));
    return x;
  });
  await sendAll(d, me.tenantId, to.email ? [{ to: to.email, stage: "assigned", title: out.title, due: out.due, id: out.id }] : [], me.name, me.ip);
  return { status: 201, body: { id: out.id } };
}

/** The evidence a request produced, as the reviewer sees the SoD: the requests whose assignee may not review it. */
export async function requestsOfEvidence(t: WsTx, e: Evidence): Promise<EvidenceRequest[]> {
  const out: EvidenceRequest[] = [];
  for (const id of e.requestIds ?? []) { const r = await t.get<EvidenceRequest>(ER_KIND, id); if (r) out.push(r.data); }
  return out;
}
/** A decision on evidence a request produced closes the request (Accepted) or returns it to its assignee (Rejected), and tells them. */
export async function onEvidenceReviewed(t: WsTx, e: Evidence, decision: "Accepted" | "Rejected", note: string) {
  const me = t.actor; const at = isoUtc(t.now);
  for (const id of e.requestIds ?? []) {
    const rec = await t.get<EvidenceRequest>(ER_KIND, id); if (!rec) continue; const x = rec.data;
    if (x.status !== "Submitted" || x.submissions.at(-1)?.evidenceId !== e.id) continue;
    if (decision === "Accepted") {
      x.status = "Accepted"; x.rejection = null; x.events.push({ status: "Accepted", at, by: me.name });
      await t.update(ER_KIND, id, x, rec.version);
      await t.audit("evidence.request.accepted", `${id}: ${e.id} v${e.ver} accepted by ${me.name}; request closed`, CAT, false, { record: { kind: ER_KIND, id } });
      await t.notify(x.assigneeId, `Accepted: your evidence for ${x.title}. The request is closed.`, erPath(id));
      if (x.requesterId !== me.id) await t.notify(x.requesterId, `${me.name} accepted the evidence for ${x.title}. The request is closed.`, erPath(id));
    } else {
      x.status = "Rejected"; x.rejection = { reason: note, by: me.name, byId: me.id, at, evidenceId: e.id }; x.events.push({ status: "Rejected", at, by: me.name, note });
      await t.update(ER_KIND, id, x, rec.version);
      await t.audit("evidence.request.returned", `${id}: ${e.id} v${e.ver} returned to ${x.assignee} by ${me.name}: ${note}`, CAT, false, { record: { kind: ER_KIND, id } });
      await t.notify(x.assigneeId, `Returned: ${x.title} needs changes. Read the reviewer's reason, then submit again.`, erPath(id));
      if (x.requesterId !== me.id) await t.notify(x.requesterId, `${me.name} returned the evidence for ${x.title} to ${x.assignee}.`, erPath(id));
    }
  }
}
/** Evidence a submitted request produced was deleted (the two-admin deletion): the request waits for its assignee again. */
export async function onEvidenceDeleted(t: WsTx, e: Evidence) {
  for (const id of e.requestIds ?? []) {
    const rec = await t.get<EvidenceRequest>(ER_KIND, id); if (!rec) continue; const x = rec.data;
    x.evidenceIds = x.evidenceIds.filter((v) => v !== e.id);
    if (x.status !== "Submitted" && x.status !== "Accepted") { await t.update(ER_KIND, id, x, rec.version); continue; }
    if (x.status === "Accepted") { await t.update(ER_KIND, id, x, rec.version); continue; } // closed: the deletion is in the evidence's own log
    x.status = "Open"; x.events.push({ status: "Open", at: isoUtc(t.now), by: "System", note: `Evidence ${e.id} was deleted` });
    await t.update(ER_KIND, id, x, rec.version);
    await t.audit("evidence.request.reopened", `${id}: evidence ${e.id} was deleted; waiting for ${x.assignee} again`, CAT, true, { record: { kind: ER_KIND, id } });
    await t.notify(x.assigneeId, `The evidence you submitted for ${x.title} was deleted. Upload and submit it again.`, erPath(id));
  }
}

export function evidenceRequestRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, a: Actor, w: (t: WsTx) => Promise<T>) => d.ws.tx(a, d.now(), w);
  const gate = (a: Actor) => { if (!viewRole(a.role)) refuse("Not permitted."); };

  const list = wsRoute(h, null, async (d, _r, c) => {
    gate(c.actor); await sweep(d, c.actor);
    return ok(await tx(d, c.actor, async (t) => ({
      requests: (await t.list<EvidenceRequest>(ER_KIND)).map((x) => x.data).filter((x) => sees(c.actor, x)).map((x) => view(x, c.actor)).reverse(),
      reminderDays: await reminderDaysIn(t), filesConfigured: d.files.configured, uploadMax: uploadLimitBytes(await uploadLimitMb(t)),
    })));
  });
  const detail = wsRoute(h, null, async (d, r, c) => {
    gate(c.actor); const id = str(r.path[2], 20); await sweep(d, c.actor);
    return ok(await tx(d, c.actor, async (t) => view((await request(t, c.actor, id)).data, c.actor)));
  });
  const create = wsRoute(h, null, async (d, r, c) => { gate(c.actor); return createRequest(d, c.actor, r.body); });

  /** The assignee uploads one file (raw bytes): the platform's check, then the request's expected types; kept as a draft until submitted. */
  const upload = wsRoute(h, null, async (d, r, c) => {
    gate(c.actor); const id = str(r.path[2], 20); const me = c.actor;
    const x0 = await tx(d, me, async (t) => (await request(t, me, id)).data);
    refuse(erUploadBlock({ status: x0.status, assignee: x0.assigneeId === me.id, files: x0.drafts.length }));
    if (!d.files.configured) refuse("File storage is not configured yet. Ask the platform owner to create the evidence bucket (SUPABASE.md section 4d).");
    const name = String(r.body.name ?? "");
    const typeBad = erTypeBlock(name, x0.types);
    if (typeBad) { // recorded like any refused upload (file.refused), in its own unit of work
      await tx(d, me, (t) => t.audit("file.refused", `Evidence request ${id}: ${name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 200)}: type-not-expected (expects ${x0.types.join(", ")})`, "Security"));
      throw new WsRefused(typeBad, 422);
    }
    const acc = await acceptUpload(d, me, r, "evidence", `request ${id}`); // WS5: name, type, size, content, re-encoded pictures, malware scan
    if (erTypeBlock(acc.name, x0.types)) invalid(erTypeBlock(acc.name, x0.types)!);
    const fileId = randomUUID(); const path = `${me.tenantId}/${id}/${fileId}.${acc.ext}`;
    await d.files.put(path, acc.bytes, acc.type);
    try {
      return await tx(d, me, async (t) => {
        const rec = await request(t, me, id); const x = rec.data;
        refuse(erUploadBlock({ status: x.status, assignee: x.assigneeId === me.id, files: x.drafts.length })); // again, under the row lock
        x.drafts.push({ id: fileId, name: acc.name, size: kb(acc.bytes.length), bytes: acc.bytes.length, by: me.name, byId: me.id, at: isoUtc(t.now), path, sha256: acc.sha256, type: acc.type, scan: acc.scan });
        await t.update(ER_KIND, id, x, rec.version);
        await t.audit("evidence.request.file.added", `${id}: ${acc.name} (${kb(acc.bytes.length)}; malware scan: ${acc.scan.status}) by ${me.name}; not submitted yet`, CAT);
        return ok({ id: fileId });
      });
    } catch (e) { await d.files.remove([path]).catch(() => undefined); throw e; }
  });
  /** The assignee discards a draft before submitting it (it never became evidence, so its bytes go). */
  const fileAction = wsRoute(h, null, async (d, r, c) => {
    gate(c.actor); const id = str(r.path[2], 20); const fileId = str(r.path[4], 64); const me = c.actor;
    if (r.path[5] !== "remove") return missing("Action");
    let gone = "";
    const res = await tx(d, me, async (t) => {
      const rec = await request(t, me, id); const x = rec.data;
      const f = x.drafts.find((y) => y.id === fileId && (erLibrary(me.role) || y.byId === me.id)) ?? missing("File");
      refuse(x.assigneeId === me.id ? null : "Only the person asked for this evidence can discard their files.", ["Open", "Rejected", "Overdue"].includes(x.status) ? null : `This request is ${x.status.toLowerCase()}.`);
      x.drafts = x.drafts.filter((y) => y.id !== fileId); gone = f.path;
      await t.update(ER_KIND, id, x, rec.version);
      await t.audit("evidence.request.file.discarded", `${id}: ${f.name} discarded by ${me.name} before it was submitted`, CAT);
      return ok();
    });
    if (gone) await d.files.remove([gone]).catch(() => undefined);
    return res;
  });

  const action = wsRoute(h, null, async (d, r, c) => {
    gate(c.actor); const id = str(r.path[2], 20); const what = r.path[3]; const me = c.actor;
    if (!["submit", "reassign", "cancel"].includes(what)) return missing("Action");
    const people = what === "reassign" ? await peopleOf(d, me) : null;
    if (what === "submit") { // frozen populations (GAP-025): a new version of evidence an engagement holds is refused, as on the evidence page
      const evId = await tx(d, me, async (t) => (await request(t, me, id)).data.evidenceIds.at(-1) ?? null);
      if (evId) await assertNotFrozen(d, me, "evidence", evId, "new version (evidence request)");
    }
    let mails: Mail[] = []; let drop: string[] = [];
    const res = await tx(d, me, async (t) => {
      const rec = await request(t, me, id); const x = rec.data; const at = isoUtc(t.now);
      if (what === "submit") {
        refuse(erSubmitBlock({ status: x.status, assignee: x.assigneeId === me.id, files: x.drafts.length }));
        const note = txt(r.body.note, ER_NOTE_MAX);
        const files = x.drafts; x.drafts = [];
        const prev = x.evidenceIds.length ? await t.get<Evidence>("evidence", x.evidenceIds.at(-1)!) : null;
        let ev: Evidence; let evVersion = 0; let created = false;
        if (prev) {
          ev = prev.data; evVersion = prev.version;
          // the files of this request's earlier submission leave the current version and stay in its history (as WS10 keeps removed files)
          const earlier = new Set(x.submissions.flatMap((s) => s.files.map((f) => f.id)));
          const from = ev.ver;
          for (const f of ev.attachments.filter((a) => earlier.has(a.id))) (ev.retained ??= []).push({ ...f, ver: from, removedInVer: from + 1, removedAt: at, removedBy: me.name, removedById: me.id, note: `Replaced when ${id} was submitted again` });
          ev.attachments = [...ev.attachments.filter((a) => !earlier.has(a.id)), ...files];
          ev.ver = from + 1; ev.updated = at;
          ev.history.push({ ver: ev.ver, at, by: me.name, byId: me.id, note: `Submitted again for ${id}${note ? `: ${note}` : ""}` });
          if (x.controlId && !(ev.controls ?? []).includes(x.controlId)) ev.controls = [...(ev.controls ?? []), x.controlId];
          const old = ev.review.status; ev.review = { status: "Pending review" };
          if (old !== "Pending review") await t.audit("evidence.review.reset", `${ev.id} v${ev.ver}: ${old} → Pending review after a new submission for ${id}`);
        } else {
          const evId = `EV-${await t.next("evidence", 208)}`; created = true;
          ev = { id: evId, name: x.title, type: erEvidenceType(files[0].name), updated: at, by: me.name, byId: me.id, note: note || `Submitted for evidence request ${id}`, ver: 1, attachments: files,
            history: [{ ver: 1, at, by: me.name, byId: me.id, note: `Submitted for ${id}${note ? `: ${note}` : ""}` }], review: { status: "Pending review" },
            controls: x.controlId ? [x.controlId] : [], requestIds: [id] };
        }
        ev.requestIds = [...new Set([...(ev.requestIds ?? []), id])];
        // the requester reviews it unless they contributed to it (the evidence rule); a named reviewer who now is a contributor is replaced
        const contributors = new Set([ev.byId, ...ev.history.map((h) => h.byId), ...ev.attachments.map((a) => a.byId)].filter(Boolean));
        const reviewerOk = (uid: string | undefined) => !!uid && !contributors.has(uid) && uid !== x.assigneeId;
        let reviewerSet = false;
        if (!reviewerOk(ev.reviewer?.userId) && reviewerOk(x.requesterId)) { ev.reviewer = { userId: x.requesterId, name: x.requester, at, by: me.name, byId: me.id }; reviewerSet = true; }
        if (created) {
          await t.insert("evidence", ev.id, ev);
          await t.audit("evidence.created", `${ev.id} v1 collected by ${me.name} for evidence request ${id}${ev.controls?.length ? `; supports ${ev.controls.join(", ")}` : ""}`);
        } else {
          await t.update("evidence", ev.id, ev, evVersion);
          await t.audit("evidence.version.created", `${ev.id} v${ev.ver} by ${me.name} for evidence request ${id}`);
        }
        for (const f of files) await t.audit("evidence.attachment.added", `${ev.id} v${ev.ver}: ${f.name} (${f.size}; malware scan: ${f.scan?.status ?? "Not scanned"}) from evidence request ${id}`, CAT, false, { record: { kind: "evidence", id: ev.id } });
        if (reviewerSet) await t.audit("evidence.reviewer.assigned", `${ev.id} v${ev.ver}: ${x.requester} (the requester of ${id})`, CAT, false, { record: { kind: "evidence", id: ev.id } });
        const from = x.status; x.status = "Submitted"; x.evidenceIds = [...new Set([...x.evidenceIds, ev.id])];
        x.submissions.push({ n: x.submissions.length + 1, at, by: me.name, byId: me.id, evidenceId: ev.id, ver: ev.ver, files: files.map((f) => ({ id: f.id, name: f.name })), note });
        x.events.push({ status: "Submitted", at, by: me.name, ...(note ? { note } : {}) });
        await t.update(ER_KIND, id, x, rec.version);
        await t.audit("evidence.request.submitted", `${id}: ${from} → Submitted by ${me.name}; ${files.length} file${files.length === 1 ? "" : "s"} as ${ev.id} v${ev.ver}, waiting for review`, CAT);
        await t.notify(x.requesterId, `${me.name} submitted evidence for ${x.title} (${ev.id}). It is waiting for review.`, `/ws/evidence/${ev.id}`);
        if (ev.reviewer?.userId && ev.reviewer.userId !== x.requesterId) await t.notify(ev.reviewer.userId, `${me.name} submitted evidence ${ev.id} for ${x.title}. Review it.`, `/ws/evidence/${ev.id}`);
        return ok({ evidenceId: ev.id, ver: ev.ver });
      }
      const reason = txt(r.body.reason, 300); const rb = reasonBlock(reason);
      if (what === "reassign") {
        refuse(erReassignBlock({ status: x.status, requester: x.requesterId === me.id, role: me.role }));
        if (rb) invalid(rb);
        const to = people!.get(str(r.body.assigneeId, 100)) ?? invalid("Choose who should provide the evidence: an active member of your company.");
        refuse(erAssigneeBlock({ role: to.role, self: to.id === me.id, name: to.name }), to.id === x.assigneeId ? `${to.name} is already assigned.` : null);
        let due = x.due;
        if (r.body.due !== undefined && r.body.due !== "" && r.body.due !== x.due) {
          const bad = erDueBlock(r.body.due, t.now, me.tz); if (bad) invalid(bad);
          due = String(r.body.due);
        }
        const old = { id: x.assigneeId, name: x.assignee }; drop = x.drafts.map((f) => f.path);
        x.drafts = []; x.assignee = to.name; x.assigneeId = to.id;
        if (due !== x.due) { x.due = due; x.dueAt = endOfLocalDay(due, (await companyZoneIn(t)) ?? undefined); x.notified = { reminder: null, overdue: null }; }
        else x.notified = { ...x.notified, reminder: null }; // the new assignee gets their own reminder
        const from = x.status;
        if (x.status === "Overdue" && t.now < x.dueAt) x.status = x.rejection ? "Rejected" : "Open";
        x.events.push({ status: "Reassigned", at, by: me.name, note: `${old.name} → ${to.name}: ${reason}` });
        if (x.status !== from) x.events.push({ status: x.status, at, by: me.name });
        await t.update(ER_KIND, id, x, rec.version);
        await t.audit("evidence.request.reassigned", `${id}: ${old.name} → ${to.name} by ${me.name}; due ${x.due}; reason: ${reason}${drop.length ? `; ${drop.length} unsubmitted file(s) of ${old.name} discarded` : ""}`, CAT);
        await t.notify(old.id, `${me.name} reassigned ${x.title} to someone else. You no longer need to provide it.`);
        await t.notify(to.id, `${me.name} asked you for evidence: ${x.title}, due ${x.due}.`, erPath(id));
        if (to.email) mails = [{ to: to.email, stage: "assigned", title: x.title, due: x.due, id }];
        return ok({ assignee: to.name, status: x.status });
      }
      // cancel
      refuse(erCancelBlock({ status: x.status, requester: x.requesterId === me.id, role: me.role }));
      if (rb) invalid(rb);
      const from = x.status; drop = x.drafts.map((f) => f.path); x.drafts = [];
      x.status = "Cancelled"; x.cancelled = { reason, by: me.name, byId: me.id, at }; x.events.push({ status: "Cancelled", at, by: me.name, note: reason });
      await t.update(ER_KIND, id, x, rec.version);
      await t.audit("evidence.request.cancelled", `${id}: ${from} → Cancelled by ${me.name}; reason: ${reason}${drop.length ? `; ${drop.length} unsubmitted file(s) discarded` : ""}`, CAT);
      await t.notify(x.assigneeId, `${me.name} cancelled the request for ${x.title}. You no longer need to provide it.`, erPath(id));
      return ok({ status: "Cancelled" });
    });
    if (drop.length) await d.files.remove(drop).catch(() => undefined); // drafts never became evidence
    await sendAll(d, me.tenantId, mails, me.name, me.ip);
    return res;
  });

  const settingsGet = wsRoute(h, null, async (d, _r, c) => { gate(c.actor); return ok({ reminderDays: await tx(d, c.actor, reminderDaysIn) }); });
  const settingsSet = wsRoute(h, null, async (d, r, c) => {
    refuse(c.actor.role === "admin" ? null : "Only a company admin can change evidence request reminders.");
    const v = r.body.reminderDays;
    if (!Number.isInteger(v) || (v as number) < ER_REMINDER.min || (v as number) > ER_REMINDER.max) invalid(`Choose from ${ER_REMINDER.min} (no reminder) to ${ER_REMINDER.max} days.`);
    return ok(await tx(d, c.actor, async (t) => {
      const rec = await t.get<ErSettings>(SETTINGS.kind, SETTINGS.id); const before = erReminderDays(rec?.data.reminderDays); const to = v as number;
      if (before === to) return { reminderDays: to };
      const data: ErSettings = { reminderDays: to, changedBy: t.actor.name, changedAt: t.now };
      if (rec) await t.update(SETTINGS.kind, SETTINGS.id, data, rec.version); else await t.insert(SETTINGS.kind, SETTINGS.id, data);
      await t.audit("evidence.request.settings.changed", `Reminder before the due date: ${before} → ${to} day(s)${to === 0 ? " (off)" : ""}`, "Security", false, { record: null, changes: { reminderDays: { from: before, to } } });
      return { reminderDays: to };
    }));
  });

  // the upload route comes before ":what" so that "files" is never taken for an action
  return {
    "GET ws/data/evidence-requests": list, "GET ws/evidence-requests/:id": detail, "POST ws/evidence-requests": create,
    "POST ws/evidence-requests/:id/files": upload, "POST ws/evidence-requests/:id/files/:fileId/:what": fileAction, "POST ws/evidence-requests/:id/:what": action,
    "GET ws/evidence-request-settings": settingsGet, "POST ws/evidence-request-settings": settingsSet,
  };
}

/** WS4: a request's files for the viewer or a download, with the same checks as reading the request: the request must be visible to the
 *  person, and someone outside the Evidence library opens only the files they uploaded themselves (drafts, or files they submitted). */
export const evidenceRequestFiles: FileSurfaceDef = {
  mod: "work",
  async find(t: WsTx, a: Actor, id: string, fileId: string) {
    const rec = await request(t, a, id); const x = rec.data; const lib = erLibrary(a.role);
    const draft = x.drafts.find((f) => f.id === fileId);
    if (draft) {
      if (!lib && draft.byId !== a.id) missing("File");
      return { surface: "evidence-request", recordId: id, recordVersion: rec.version, recordLabel: "(not submitted)", fileId, name: draft.name, path: draft.path, sha256: draft.sha256, cat: CAT };
    }
    const sub = x.submissions.find((s) => s.files.some((f) => f.id === fileId));
    if (!sub || (!lib && sub.byId !== a.id)) missing("File");
    const ev = await t.get<Evidence>("evidence", sub!.evidenceId);
    const f = ev ? [...ev.data.attachments, ...(ev.data.retained ?? [])].find((y) => y.id === fileId) : undefined;
    if (!f) missing("File");
    return { surface: "evidence-request", recordId: id, recordVersion: rec.version, recordLabel: `submission ${sub!.n} (${sub!.evidenceId} v${sub!.ver})`, fileId, name: f!.name, path: f!.path, sha256: f!.sha256, cat: CAT };
  },
};
