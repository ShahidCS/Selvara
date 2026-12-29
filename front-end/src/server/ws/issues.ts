/* Server-only. Issues (remediation) on the server (production programme group 3; inventory group 3, section 2). Writers are admins, owners and
   analysts; owner, due date and severity change only by an admin or owner and never while a closure waits; High and Critical issues close
   only when a different person verifies the fix (four-eyes request `issue.close`: never the owner or the proposer). A High or Critical issue
   keeps its severity, open or closed. Reopening a closed issue needs a reason and moves its closure and verification to the issue's closure
   history (BP-001). A closed issue, or one with any work recorded on it, is never deleted. Deliberate differences
   from the demonstration, decided for production: the owner is a member of the company and the due date is a real date (the screens read
   "Overdue 3d" / "Due 5d" computed from it each day), links point at controls and risks that exist, every action is in the audit log
   (including task changes, root cause and links), a deleted issue stays in storage for the audit trail, and the owner is told when an issue
   is assigned to them or a closure is decided. */
import { leadsProgramme } from "@/lib/duties";
import { approvalBlock } from "@/lib/rules";
import { NO_CLOSURE_VERIFIER } from "@/lib/requestPath";
import {
  ISSUE_CLOSE_TTL_H, ISSUE_SEVERITIES, ISSUE_STATES, ISSUE_WORK_ACTION, isHighSeverity, isoDayOf, closureSignedOff, issueContentBlock, issueCoreBlock, issueDeleteBlock, issueDueText, issueHasWork, issueReasonBlock,
  issueWriteBlock, localDayOf, roleBlock,
  archivedControlBlock, closureRejectedText, recordTitleBlock, type ClosureRejection,
} from "@/lib/rulesWs";
import type { Deps } from "../types";
import { approvalsView, approversFor, assertApprovers, invalid, membersOf, missing, modAllowed, namesOf, ok, refuse, str, sweepApprovals, tellAboutRecord, txt, wsRoute, type Member, type WsHelpers, baseOf } from "./common";
import { workOwner } from "./risk";
import type { Actor, Rec, RecordAuditEntry, WsTx } from "./store";

export interface Issue {
  id: string; title: string; sev: string; status: string; owner: string; ownerId: string; dueDate: string; createdBy: string; createdById: string;
  tasks: { text: string; done: boolean }[]; rootCause: string; corrective: string; linkedControls: string[]; linkedRisks: string[];
  closure?: { approvalId: string; by: string; byId: string; at: string; note: string };
  verification?: { by: string; at: string; note: string; approvalId: string; proposedBy: string };
  rejected?: ClosureRejection;
  source?: string;
  /** BP-001: the direct closure in force (Low and Medium), as `verification` is for a verified one. */
  closedBy?: { by: string; byId: string; at: string };
  /** BP-001: every closure the issue was reopened from, oldest first, never cleared. */
  closures?: ClosureRecord[];
  /** BP-001: its status moved at least once (a move back to Open leaves no other trace on the issue). */
  progressed?: boolean;
  /** GAP-028: progress notes the owner adds from My Work when their role cannot open Issues (newest last, at most ISSUE_NOTES_MAX). */
  notes?: ProgressNote[];
}
/** BP-001: a closure as it stood when the issue was reopened, with who reopened it, when and why. */
export interface ClosureRecord { closure?: Issue["closure"]; verification?: Issue["verification"]; closedBy?: Issue["closedBy"]; reopenedBy: string; reopenedById: string; reopenedAt: string; reason: string }
/** A progress note on an issue or a treatment action (GAP-028). */
export interface ProgressNote { at: number; by: string; byId: string; text: string }
export const ISSUE_NOTES_MAX = 100;
export const ISSUE_KINDS = ["issue.close"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dueOf = (v: unknown, now: number): string => {
  const s = txt(v, 10); if (!s) return isoDayOf(now + 14 * 86400_000);
  if (!ISO.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z"))) invalid("Enter a valid due date.");
  return s;
};
/** The issue as the screens read it: `due` is the text every module tests for "Overdue". */
/** EDGE-16: "Due today" and "Overdue" count from the viewer's own day. */
export const issueView = (x: Issue, now: number, tz?: string) => ({ ...x, due: issueDueText(x.dueDate, localDayOf(now, tz)) });
async function load(t: WsTx, id: string): Promise<Rec<Issue>> { return (await t.get<Issue>("issue", str(id, 40))) ?? missing("Issue"); }
async function pendingOf(t: WsTx, x: Issue) {
  if (!x.closure) return null; const a = await t.approval(x.closure.approvalId, ISSUE_KINDS);
  return a && a.status === "Pending" && a.expiresAt > t.now ? a : null;
}
/** Creates an issue (also used by other modules: an audit finding, an AI signal, an automation rule). */
export async function createIssueIn(t: WsTx, f: { title: string; sev: string; owner: { id: string; name: string }; dueDate: string; source?: string; control?: string }) {
  const id = `R-${await t.next("issue", 60)}`;
  const x: Issue = {
    id, title: f.title, sev: f.sev, status: "Open", owner: f.owner.name, ownerId: f.owner.id, dueDate: f.dueDate, createdBy: t.actor.name, createdById: t.actor.id,
    tasks: [], rootCause: "", corrective: "", linkedControls: f.control ? [f.control] : [], linkedRisks: [], ...(f.source ? { source: f.source } : {}),
  };
  await t.insert("issue", id, x);
  await t.audit("issue.created", `${id} (${f.sev}) by ${t.actor.name}`, "Control");
  if (f.control) await t.audit("issue.linked", `${id} → ${f.control}`, "Control");
  await tellAboutRecord(t, [f.owner.id], "issues", `/ws/issues/${id}`, `${t.actor.name} assigned you issue ${id} ${f.title.slice(0, 80)} (due ${f.dueDate}).`);
  return x;
}
/** GAP-023: an audit finding accepted as this issue (its source `AUD-nn/F-n`) follows the issue: Closed when the issue is closed (moved to
 *  Closed, or verified for High and Critical), Open again when the issue is reopened, audited on the engagement. A completed engagement's
 *  finding follows too (its remediation usually ends after the audit); nothing else in it changes. The engagement is read here with the few
 *  fields used (audits.ts imports this module, so it does not import audits.ts). */
interface LinkedFinding { id: string; issue: string; status: string; closedBy?: string; closedAt?: string; closedHow?: string }
async function followFinding(t: WsTx, x: Issue, closed: boolean, how: string) {
  const m = /^(AUD-\d{1,6})\/(F-\d{1,8})$/.exec(x.source ?? ""); if (!m) return;
  const rec = await t.get<{ id: string; name: string; findings: LinkedFinding[] }>("audit", m[1]); if (!rec) return;
  const f = rec.data.findings.find((y) => y.id === m[2] && y.issue === x.id); if (!f) return;
  if (closed ? f.status !== "Open" : f.status !== "Closed") return;
  if (closed) Object.assign(f, { status: "Closed", closedBy: t.actor.name, closedAt: isoDayOf(t.now), closedHow: `issue ${x.id} ${how}` });
  else { f.status = "Open"; delete f.closedBy; delete f.closedAt; delete f.closedHow; }
  await t.update("audit", rec.id, rec.data, rec.version);
  await t.audit(closed ? "audit.finding.closed" : "audit.finding.reopened", `${rec.data.id} ${f.id}: issue ${x.id} ${how} by ${t.actor.name}`, "Audit", false, { record: { kind: "audit", id: rec.data.id } });
}
/** The newest of the issue's own audit entries that matches, reading every page of them (for issues written before a field was kept on them). */
async function auditEntryOf(t: WsTx, id: string, match: (e: RecordAuditEntry) => boolean): Promise<RecordAuditEntry | undefined> {
  for (let before: number | null = null; ;) {
    const page: RecordAuditEntry[] = await t.recordAudit({ kind: "issue", id, legacy: ["issue."], before, limit: 200 });
    const hit = page.find(match); if (hit || page.length < 200) return hit;
    before = page[page.length - 1].chainN;
  }
}
/** The pending closure of an issue, if any (a request that has not run out). */
export const pendingClosureOf = pendingOf;
const CLOSURE = { kind: "issue.close", approverRoles: ["admin", "owner", "analyst"] };
/** The active members who could verify a closure this person proposes. */
export const closureDeciders = (d: Deps, me: Actor): Promise<Member[]> => approversFor(d, me, "issues", CLOSURE);
/** Proposes closing the issue: a four-eyes request `issue.close` that a different person verifies (never the owner or the proposer).
 *  `anySeverity` (GAP-028): the owner proposing from My Work, whose role cannot move the status, may propose closing a Low or Medium
 *  issue too; `via` is added to the audit entry. `deciders`: closureDeciders, read before the unit of work (connGuard.ts); with none left it
 *  is refused, because nobody could verify it. */
export async function proposeClosureIn(t: WsTx, rec: Rec<Issue>, noteIn: unknown, deciders: readonly Member[], opts: { anySeverity?: boolean; via?: string } = {}) {
  const x = rec.data;
  if (x.status === "Closed") invalid("Already closed.");
  if (await pendingOf(t, x)) invalid("A closure is already awaiting verification.");
  if (!opts.anySeverity && !isHighSeverity(x.sev)) invalid("Only High/Critical issues need verification; move the status directly.");
  const note = txt(noteIn, 500); if (note.length < 10) invalid("A description of the fix of at least 10 characters is required.");
  assertApprovers(t.actor, deciders, { ...CLOSURE, forbid: [x.ownerId], needs: 1, none: NO_CLOSURE_VERIFIER });
  const a = await t.request({ kind: "issue.close", title: `Verify closure of ${x.id} ${x.title}`.slice(0, 200), subject: x.id, payload: { issueId: x.id, note }, needs: 1,
    approverRoles: ["admin", "owner", "analyst"], forbid: [x.ownerId].filter(Boolean), ttlMs: ISSUE_CLOSE_TTL_H * 3600_000 });
  x.closure = { approvalId: a.id, by: t.actor.name, byId: t.actor.id, at: isoDayOf(t.now), note }; delete x.rejected;
  await t.update("issue", rec.id, x, rec.version);
  await t.audit("issue.closure.proposed", `${x.id} (${x.sev}) ${a.id} by ${t.actor.name}${opts.via ? `; ${opts.via}` : ""}`, "Control");
  return a.id;
}
/** Withdraws the pending closure: only the person who proposed it. */
export async function withdrawClosureIn(t: WsTx, rec: Rec<Issue>, via?: string) {
  const x = rec.data; const a = await pendingOf(t, x); if (!a) invalid("No closure is awaiting verification.");
  if (a!.requestedBy !== t.actor.id) refuse("Only the person who proposed the closure can withdraw it.");
  await t.setApproval(a!.id, "Withdrawn"); await t.audit("approval.issue.close.withdrawn", `${a!.title} (${a!.id})`, "Approval");
  await t.audit("issue.closure.withdrawn", `${x.id} ${a!.id}${via ? `; ${via}` : ""}`, "Control");
}
/** GAP-028: a progress note on the issue (1 to 1,000 characters), kept on the issue and in the audit log. */
export async function issueNoteIn(t: WsTx, rec: Rec<Issue>, textIn: unknown, via: string) {
  const x = rec.data; const text = txt(textIn, 1000); if (!text) invalid("Write the progress note.");
  if (x.status === "Closed") invalid("This issue is closed.");
  if ((x.notes ??= []).length >= ISSUE_NOTES_MAX) invalid(`An issue can have at most ${ISSUE_NOTES_MAX} progress notes.`);
  x.notes.push({ at: t.now, by: t.actor.name, byId: t.actor.id, text });
  await t.update("issue", rec.id, x, rec.version);
  await t.audit("issue.progress.noted", `${x.id}: ${text.slice(0, 200)}; ${via}`, "Control");
}

export function issueRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  /** `members`: the company's members, read before the unit of work (connGuard.ts) for the actions that need them. */
  const write = (fn: (d: Deps, t: WsTx, rec: Rec<Issue>, b: Record<string, unknown>, p: string[], members: Member[]) => Promise<unknown>, opts: { members?: boolean; /** the members who could verify a closure instead (closureDeciders) */ deciders?: boolean; /** BP-003: decides a request (common.ts wsRoute) */ decides?: boolean } = {}) => wsRoute(h, "issues", async (d, r, c) => {
    refuse(opts.decides && leadsProgramme(c.actor.duties ?? [], c.actor.tier ?? "standard") ? null : issueWriteBlock(c.actor.role));
    const members = opts.members ? await membersOf(d, c.actor) : opts.deciders ? await closureDeciders(d, c.actor) : [];
    return tx(d, c, async (t) => { await sweepApprovals(t, ISSUE_KINDS); const rec = await load(t, r.path[2]); const out = await fn(d, t, rec, r.body, r.path, members); return ok(out ?? true); });
  }, { decides: opts.decides });

  const data = wsRoute(h, "issues", async (d, _r, c) => {
    const names = namesOf(await membersOf(d, c.actor)); // read before the unit of work (connGuard.ts)
    return ok(await tx(d, c, async (t) => {
      await sweepApprovals(t, ISSUE_KINDS);
      return { issues: (await t.list<Issue>("issue")).map((x) => issueView(x.data, t.now, t.actor.tz)).reverse(), approvals: await approvalsView(t, ISSUE_KINDS, names) };
    }));
  });
  const create = wsRoute(h, "issues", async (d, r, c) => {
    refuse(issueWriteBlock(c.actor.role));
    const title = txt(r.body.title, 200); if (!title) invalid("Title is required."); { const bad = recordTitleBlock("Issue title", title); if (bad) invalid(bad); }
    const sev = (ISSUE_SEVERITIES as readonly string[]).includes(String(r.body.sev)) ? String(r.body.sev) : "High";
    const owner = await workOwner(d, c.actor, { id: r.body.ownerId, name: r.body.owner }, "issues");
    const dueDate = dueOf(r.body.due, d.now());
    const about = str(r.body.control, 40); // opened from a failing control: linked to it at once, by the rule of the link below
    return tx(d, c, async (t) => {
      if (about) refuse(archivedControlBlock(((await t.get<{ id: string; archived?: unknown }>("control", about)) ?? missing("Control"))!.data));
      const x = await createIssueIn(t, { title, sev, owner, dueDate, control: about || undefined }); return ok({ id: x.id });
    });
  });
  const update = wsRoute(h, "issues", async (d, r, c) => {
    refuse(issueWriteBlock(c.actor.role));
    const title = txt(r.body.title, 200); if (!title) invalid("Title is required.");
    const ms = await membersOf(d, c.actor);
    return tx(d, c, async (t) => {
      await sweepApprovals(t, ISSUE_KINDS);
      const rec = await load(t, r.path[2]); const x = rec.data;
      { const bad = recordTitleBlock("Issue title", title, x.title); if (bad) invalid(bad); } // a longer title already on the issue stays until it is changed
      const sev = String(r.body.sev ?? x.sev); const dueDate = r.body.due === undefined ? x.dueDate : dueOf(r.body.due, t.now);
      const ownerId = str(r.body.ownerId ?? x.ownerId, 100); const owner = ms.find((m) => m.id === ownerId && (modAllowed(m.role, "issues") || modAllowed(m.role, "work")));
      const prevOwner = x.ownerId;
      const core = sev !== x.sev || ownerId !== x.ownerId || dueDate !== x.dueDate;
      if (core) {
        refuse(issueCoreBlock(c.actor.role));
        if (await pendingOf(t, x)) invalid("Withdraw the pending closure before changing owner, due date or severity.");
        if (!(ISSUE_SEVERITIES as readonly string[]).includes(sev)) invalid("Unknown severity.");
        if (!owner) invalid("Choose a member whose role can work on this.");
        // four-eyes on closing High/Critical cannot be side-stepped by lowering the severity first, nor by lowering it on a closed issue and reopening it
        if (isHighSeverity(x.sev) && !isHighSeverity(sev)) invalid("A High or Critical issue keeps its severity, open or closed: its closure always needs a different person to verify the fix.");
      }
      if (!core && title === x.title) return ok(true);
      const was = `${x.sev}/${x.owner}/${x.dueDate}`;
      x.title = title; x.sev = sev; if (owner) { x.owner = owner.name; x.ownerId = owner.id; } x.dueDate = dueDate;
      await t.update("issue", rec.id, x, rec.version);
      await t.audit("issue.updated", `${x.id}` + (core ? ` core fields ${was} → ${x.sev}/${x.owner}/${x.dueDate} by ${c.actor.name}` : " title"), "Control");
      if (owner && owner.id !== prevOwner) await tellAboutRecord(t, [owner.id], "issues", `/ws/issues/${x.id}`, `${c.actor.name} assigned you issue ${x.id} ${x.title.slice(0, 80)}.`);
      return ok(true);
    });
  });
  /** WS3 (decision D6): the owner alone, as the edit route changes it (an admin or owner; never while a closure waits; a member whose role
   *  can work on issues). Also what the Issues list's bulk "Assign owner" runs for each selected issue (exports.ts BULK). */
  const owner = write(async (_d, t, rec, b, _p, members) => {
    const x = rec.data; const me = t.actor;
    refuse(issueCoreBlock(me.role));
    if (await pendingOf(t, x)) invalid("Withdraw the pending closure before changing the owner.");
    const ownerId = str(b.ownerId, 100); const to = members.find((m) => m.id === ownerId && (modAllowed(m.role, "issues") || modAllowed(m.role, "work")));
    if (!to) invalid("Choose a member whose role can work on this.");
    if (to!.id === x.ownerId) return { owner: x.owner, unchanged: true };
    const from = x.owner; x.owner = to!.name; x.ownerId = to!.id;
    await t.update("issue", rec.id, x, rec.version);
    await t.audit("issue.owner.changed", `${x.id}: ${from} → ${x.owner} by ${me.name}`, "Control");
    await tellAboutRecord(t, [to!.id], "issues", `/ws/issues/${x.id}`, `${me.name} assigned you issue ${x.id} ${x.title.slice(0, 80)}.`);
    return { owner: x.owner };
  }, { members: true });
  const status = write(async (_d, t, rec, b) => {
    const x = rec.data; const to = str(b.status, 20); const me = t.actor;
    if (!(ISSUE_STATES as readonly string[]).includes(to)) invalid("Unknown status.");
    if (to === x.status) invalid(`The issue is already ${to.toLowerCase()}.`);
    if (to === "Closed" && isHighSeverity(x.sev)) refuse("High/Critical issues are closed only after a different person verifies the fix.");
    if (x.status === "Closed") refuse(roleBlock(me.role, "reopening an issue", "admin", "owner"));
    if (await pendingOf(t, x)) invalid("A closure is awaiting verification.");
    // a reopened issue is no longer verified: the earlier verification does not cover the next closure and moves to the closure history (BP-001)
    const was = x.status; const verified = was === "Closed" && !!x.verification; let reason = "";
    if (was === "Closed") {
      reason = txt(b.reason, 500); const bad = issueReasonBlock("reopening", reason); if (bad) invalid(bad);
      // closed directly before `closedBy` was kept: who closed it, and when, from its audit entry
      if (!x.closedBy && !x.verification) {
        const e = await auditEntryOf(t, x.id, (y) => y.action === "issue.status.changed" && y.target.includes(" → Closed by "));
        if (e) x.closedBy = { by: e.actor, byId: e.actorId ?? "", at: isoDayOf(e.at) };
      }
      const signed = closureSignedOff(x);
      (x.closures ??= []).push({ ...(signed ? { closure: signed } : {}), ...(x.verification ? { verification: x.verification } : {}), ...(x.closedBy ? { closedBy: x.closedBy } : {}),
        reopenedBy: me.name, reopenedById: me.id, reopenedAt: isoDayOf(t.now), reason });
      delete x.verification; delete x.closure; delete x.closedBy;
    }
    if (to === "Closed") { x.closedBy = { by: me.name, byId: me.id, at: isoDayOf(t.now) }; delete x.rejected; }
    x.status = to; x.progressed = true; await t.update("issue", rec.id, x, rec.version);
    await t.audit("issue.status.changed", `${x.id}: ${was} → ${to} by ${me.name}${to === "Closed" && x.createdById === me.id ? " (closer is the creator)" : ""}${reason ? `; reason: ${reason}` : ""}${verified ? "; earlier verification kept in the closure history" : ""}`, "Control");
    if (to === "Closed") await followFinding(t, x, true, "closed");
    else if (was === "Closed") await followFinding(t, x, false, "reopened");
    return { from: was };
  });
  const propose = write(async (_d, t, rec, b, _p, deciders) => proposeClosureIn(t, rec, b.note, deciders), { deciders: true });
  const decideClosure = write(async (_d, t, rec, b) => {
    const x = rec.data; const me = t.actor; const a = await pendingOf(t, x); if (!a) invalid("No closure is awaiting verification.");
    const decision = str(b.decision, 10); if (decision !== "verify" && decision !== "reject") invalid("Choose verify or reject.");
    refuse([x.ownerId, x.closure!.byId].includes(me.id) ? "Segregation of duties: the verifier cannot be the assignee, the owner or the person who proposed the closure." : null);
    refuse(approvalBlock({ key: me.id, base: baseOf(me, a!) }, { status: a!.status, expiresAt: a!.expiresAt, approverRoles: a!.approverRoles, requestedBy: a!.requestedBy, forbid: a!.forbid, votes: a!.votes.map((v) => v.by) }, t.now));
    const note = txt(b.note, 500); if (note.length < 10) invalid("A verification note of at least 10 characters is required.");
    if (decision === "reject") {
      await t.setApproval(a!.id, "Rejected", note); await t.audit("approval.issue.close.rejected", `${a!.title} (${a!.id}); reason: ${note}`, "Approval");
      await t.audit("issue.closure.rejected", `${x.id} ${a!.id} by ${me.name}: ${note}`, "Control");
      x.rejected = { by: me.name, at: isoDayOf(t.now), note }; await t.update("issue", rec.id, x, rec.version);
      await tellAboutRecord(t, [x.closure!.byId], "issues", `/ws/issues/${x.id}`, closureRejectedText(me.name, x.id, note));
      return false;
    }
    await t.vote(a!.id, note); await t.setApproval(a!.id, "Approved", note);
    await t.audit("approval.issue.close.approved", `${a!.title} (${a!.id}); reason: ${note}`, "Approval");
    const from = x.status; x.status = "Closed"; x.verification = { by: me.name, at: isoDayOf(t.now), note, approvalId: a!.id, proposedBy: x.closure!.by };
    await t.update("issue", rec.id, x, rec.version);
    await t.audit("issue.closed.verified", `${x.id} (${x.sev}): ${from} → Closed; proposed by ${x.closure!.by}, verified by ${me.name} (${a!.id})`, "Control");
    await followFinding(t, x, true, "closed after the fix was verified");
    await tellAboutRecord(t, [x.closure!.byId], "issues", `/ws/issues/${x.id}`, `${me.name} verified the fix and closed issue ${x.id}.`);
    return true;
  }, { decides: true });
  const withdraw = wsRoute(h, "issues", async (d, r, c) => tx(d, c, async (t) => { await withdrawClosureIn(t, await load(t, r.path[2])); return ok(true); }));
  /** BP-001: root cause, tasks and links are frozen while a closure waits for its verifier and once the issue is closed. */
  const content: typeof write = (fn) => write(async (d, t, rec, b, p, members) => { refuse(issueContentBlock(rec.data.status, !!(await pendingOf(t, rec.data)))); return fn(d, t, rec, b, p, members); });
  const rca = content(async (_d, t, rec, b) => {
    const x = rec.data; x.rootCause = txt(b.rootCause, 2000); x.corrective = txt(b.corrective, 2000);
    await t.update("issue", rec.id, x, rec.version); await t.audit("issue.rca.saved", x.id, "Control"); return true;
  });
  const addTask = content(async (_d, t, rec, b) => {
    const x = rec.data; const text = txt(b.text, 300); if (!text) invalid("Describe the task.");
    if ((x.tasks ??= []).length >= 100) invalid("An issue can have at most 100 tasks.");
    x.tasks.push({ text, done: false }); await t.update("issue", rec.id, x, rec.version); await t.audit("issue.task.added", `${x.id}: ${text}`, "Control"); return true;
  });
  const toggleTask = content(async (_d, t, rec, _b, p) => {
    const x = rec.data; const n = Number(p[4]); const k = Number.isInteger(n) ? x.tasks?.[n] : undefined; if (!k) missing("Task");
    k!.done = !k!.done; await t.update("issue", rec.id, x, rec.version);
    await t.audit(k!.done ? "issue.task.done" : "issue.task.reopened", `${x.id}: ${k!.text}`, "Control"); return true;
  });
  const link = content(async (_d, t, rec, b) => {
    const x = rec.data; const kind = str(b.kind, 10); const v = str(b.value, 40);
    if (kind !== "control" && kind !== "risk") invalid("Choose a control or a risk.");
    const to = await t.get<{ id: string; archived?: unknown }>(kind === "control" ? "control" : "risk", v); if (!to) missing(kind === "control" ? "Control" : "Risk");
    if (kind === "control") refuse(archivedControlBlock(to!.data));
    const arr = kind === "control" ? (x.linkedControls ??= []) : (x.linkedRisks ??= []);
    if (arr.includes(v)) invalid(`${v} is already linked.`);
    arr.push(v); await t.update("issue", rec.id, x, rec.version); await t.audit("issue.linked", `${x.id} → ${v}`, "Control"); return true;
  });
  const del = write(async (_d, t, rec, b) => {
    const x = rec.data;
    // an issue from before `progressed` was kept: its own audit entries say whether work was ever recorded on it (every page of them)
    const worked = issueHasWork(x) || !!(await auditEntryOf(t, x.id, (e) => ISSUE_WORK_ACTION.test(e.action)));
    const referenced = (await t.list<{ findings?: { issue?: string }[] }>("audit")).some((a) => (a.data.findings ?? []).some((f) => f.issue === x.id));
    refuse(issueDeleteBlock({ sev: x.sev, status: x.status, worked, referenced, role: t.actor.role }));
    const reason = txt(b.reason, 500); const bad = issueReasonBlock("deleting", reason); if (bad) invalid(bad);
    await t.remove("issue", rec.id, rec.version);
    await t.audit("issue.deleted", `${x.id} (${x.sev}) by ${t.actor.name}; reason: ${reason}`, "Control"); return true;
  });

  return {
    "GET ws/data/issues": data, "POST ws/issues": create, "POST ws/issues/:id": update, "POST ws/issues/:id/owner": owner, "POST ws/issues/:id/status": status, "POST ws/issues/:id/delete": del,
    "POST ws/issues/:id/closure": propose, "POST ws/issues/:id/closure/decision": decideClosure, "POST ws/issues/:id/closure/withdraw": withdraw,
    "POST ws/issues/:id/rca": rca, "POST ws/issues/:id/tasks": addTask, "POST ws/issues/:id/tasks/:n/toggle": toggleTask, "POST ws/issues/:id/links": link,
  };
}
