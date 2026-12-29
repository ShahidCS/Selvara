/* Server-only. Dates the platform keeps and somebody has to be told about (owner decisions of 2026-12-29; the time limits are a draft for
   privacy and legal review):
   - a company closing: its Company Owner and all its Company Admins, by email and in the app, when the closure is approved or cancelled, and
     at least 7 days and at least 1 day before its data is deleted (scheduler.ts job 31). What was sent, and what could not be, is in the
     platform's log (`platform.company.closure_notice`): the company's own log is deleted with it. Never why it closes;
   - an approved account erasure whose 14 days have ended: every platform super admin, on the day and then every week until it is done or
     cancelled (job 30, `privacy.erasure.reminded`). It is never completed by a job: a super admin does it.
   Outside any unit of work (ws/connGuard.ts); each is sent once (platformNotices.ts tellOnce). */
import { CLOSE_SYSTEM, CLOSURE_REC, pstoreOf, type ClosureRecord } from "./closure";
import { erasureRecords } from "./erasure";
import { logFailure } from "./errors";
import { sendMail } from "./mail";
import { systemEntry } from "./expiry";
import { tellOnce, tellPeople } from "./platformNotices";
import type { Deps } from "./types";

const DAY = 86_400_000;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
export type ClosingStage = "approved" | "reminder" | "cancelled";
export async function tellClosing(d: Deps, x: Pick<ClosureRecord, "tenantId" | "ref" | "name" | "exportUntil">, stage: ClosingStage): Promise<void> {
  const people = (await d.dir.members(x.tenantId, "", "Active")).filter((m) => m.role === "admin" || m.role === "owner");
  const until = `${new Date(x.exportUntil).toISOString().slice(0, 16).replace("T", " ")} UTC`; let sent = 0; const failed: Record<string, number> = {};
  for (const m of people) {
    const r = await sendMail(d, m.email, { t: "company-closing", stage, company: x.name, until, link: `${d.site.origin}/login` }, { tenantId: null, actor: "System", ip: "system" });
    if (r.sent) sent++; else failed[r.reason ?? "failed"] = (failed[r.reason ?? "failed"] ?? 0) + 1;
  }
  await tellPeople(d, people.map((m) => m.userId), { tenantId: x.tenantId, link: "/ws/overview", text: stage === "cancelled" ? `The closure of ${x.name} was cancelled. Nothing was deleted, and the workspace has the access it had before.`
    : `${stage === "reminder" ? "Reminder: " : ""}${x.name} is closing. Its data is deleted for good after ${until}. Export what you need before then.` });
  const not = Object.entries(failed).map(([why, n]) => `${n} not sent (${why})`).join(", ");
  await d.store.audit(systemEntry(d.now(), "platform.company.closure_notice", `${x.ref} (${x.name}): ${stage === "reminder" ? `reminder before the deletion after ${until}` : `closure ${stage}`}; ${plural(people.length, "company admin")}, ${plural(sent, "email")} sent${not ? `, ${not}` : ""}`, "Email"));
}
/** After the approval of a closure or its cancellation has committed. A failure to tell never fails the decision. */
export async function tellClosure(d: Deps, tenantId: string, stage: "approved" | "cancelled"): Promise<void> {
  try {
    const rec = (await pstoreOf(d).tx(CLOSE_SYSTEM, d.now(), (t) => t.get<ClosureRecord>(CLOSURE_REC, tenantId), { read: true }))?.data; if (!rec) return;
    if (await tellOnce(d, `${stage === "approved" ? rec.approvalId : rec.cancelApprovalId ?? rec.approvalId}:closing-${stage}`)) await tellClosing(d, rec, stage);
  } catch (e) { logFailure("closure notices", e); }
}
/** The days before the deletion a reminder goes for; whole days left, so it comes at least that long before. */
export const CLOSING_REMINDERS = [1, 7];
export async function remindClosing(d: Deps): Promise<{ done: number; failed: number }> {
  const now = d.now(); let done = 0, failed = 0;
  const open = (await pstoreOf(d).tx(CLOSE_SYSTEM, now, (t) => t.list<ClosureRecord>(CLOSURE_REC), { read: true })).map((x) => x.data).filter((x) => x.status === "Window" && x.exportUntil > now);
  for (const x of open) try {
    const stage = CLOSING_REMINDERS.find((n) => Math.floor((x.exportUntil - now) / DAY) <= n); if (stage === undefined) continue;
    if (await tellOnce(d, `${x.approvalId}:closing-${stage}`)) { await tellClosing(d, x, "reminder"); done++; }
  } catch (e) { failed++; logFailure("cron/tick (closing reminders)", e); }
  return { done, failed };
}

export async function remindErasures(d: Deps): Promise<{ done: number; failed: number }> {
  const now = d.now(); const due = (await pstoreOf(d).tx(CLOSE_SYSTEM, now, (t) => erasureRecords(t), { read: true })).filter((x) => x.status === "Scheduled" && now >= x.dueAt);
  const told = []; for (const x of due) if (await tellOnce(d, `${x.approvalId}:due-${Math.floor((now - x.dueAt) / (7 * DAY))}`)) told.push(x);
  if (!told.length) return { done: 0, failed: 0 };
  const supers = await d.plat.superAdmins(""); const oldest = new Date(Math.min(...told.map((x) => x.dueAt))).toISOString().slice(0, 10);
  const what = told.length === 1 ? `An approved account erasure (${told[0].pseudonym}) can be completed since ${oldest}` : `${told.length} approved account erasures can be completed, the oldest since ${oldest}`;
  await tellPeople(d, supers, { link: "/admin/security", text: `${what}. Selvara does not do it by itself: erase now, or cancel with a reason, in Platform Security.`, mail: { t: "erasure-due", count: told.length, since: oldest, link: `${d.site.origin}/admin/security` } });
  for (const x of told) await d.store.audit(systemEntry(now, "privacy.erasure.reminded", `${x.pseudonym} (${x.email}): due since ${new Date(x.dueAt).toISOString().slice(0, 10)}, not completed; ${plural(supers.length, "platform super admin")} reminded; ticket ${x.ticket}`, "Access"));
  return { done: told.length, failed: 0 };
}
