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
import { sendWithin } from "./runTime";
import type { Deps } from "./types";

const DAY = 86_400_000;
const minuteOf = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
export type ClosingStage = "approved" | "reminder" | "cancelled";
const MAIL_MS = 10_000;
/** The notice in the app first, then the emails, a few at once and for a limited time, then what was sent. False: `key` was told before, or the
 *  company has nobody to tell now: the platform's log says so once, and the stage stays open, so a reminder goes out with the first run that
 *  finds somebody. */
export async function tellClosing(d: Deps, key: string, x: Pick<ClosureRecord, "tenantId" | "ref" | "name" | "exportUntil">, stage: ClosingStage): Promise<boolean> {
  const people = (await d.dir.members(x.tenantId, "", "Active")).filter((m) => m.role === "admin" || m.designation === "owner"); // every one, read first: a failed read is told by the next run
  const what = `${x.ref} (${x.name}): ${stage === "reminder" ? `reminder before the deletion after ${minuteOf(x.exportUntil)}` : `closure ${stage}`}`;
  if (!people.length) {
    if (await tellOnce(d, `${key}:nobody`)) await d.store.audit(systemEntry(d.now(), "platform.company.closure_notice", `${what}; nobody told: the company has no active Company Admin`, "Email"));
    return false;
  }
  if (!(await tellOnce(d, key))) return false;
  const until = minuteOf(x.exportUntil); const how = new Map<string, string>(people.map((m) => [m.userId, "no answer in time"]));
  await tellPeople(d, people.map((m) => m.userId), { tenantId: x.tenantId, link: "/ws/overview", text: stage === "cancelled" ? `The closure of ${x.name} was cancelled. Nothing was deleted, and the workspace has the access it had before.`
    : `${stage === "reminder" ? "Reminder: " : ""}${x.name} is closing. Its data is deleted for good after ${until}. Export what you need before then.` });
  await sendWithin(people.map((m) => async () => {
    const r = await sendMail(d, m.email, { t: "company-closing", stage, company: x.name, until, link: `${d.site.origin}/login` }, { tenantId: null, actor: "System", ip: "system" });
    how.set(m.userId, r.sent ? "" : r.reason ?? "failed");
  }), MAIL_MS, (e) => logFailure("closure notices (emails)", e));
  const all = [...how.values()]; const sent = all.filter((w) => !w).length; const not = [...new Set(all.filter(Boolean))].map((why) => `${all.filter((w) => w === why).length} not sent (${why})`).join(", ");
  await d.store.audit(systemEntry(d.now(), "platform.company.closure_notice", `${what}; ${plural(people.length, "company admin")}, ${plural(sent, "email")} sent${not ? `, ${not}` : ""}`, "Email"));
  return true;
}
/** After the approval of a closure or its cancellation has committed. A failure to tell never fails the decision. */
export async function tellClosure(d: Deps, tenantId: string, stage: "approved" | "cancelled"): Promise<void> {
  try {
    const rec = (await pstoreOf(d).tx(CLOSE_SYSTEM, d.now(), (t) => t.get<ClosureRecord>(CLOSURE_REC, tenantId), { read: true }))?.data; if (!rec) return;
    await tellClosing(d, `${stage === "approved" ? rec.approvalId : rec.cancelApprovalId ?? rec.approvalId}:closing-${stage}`, rec, stage);
  } catch (e) { logFailure("closure notices", e); }
}
/** The days before the deletion a reminder goes for; whole days left, so it comes at least that long before. */
export const CLOSING_REMINDERS = [1, 7];
export async function remindClosing(d: Deps): Promise<{ done: number; failed: number }> {
  const now = d.now(); let done = 0, failed = 0;
  const open = (await pstoreOf(d).tx(CLOSE_SYSTEM, now, (t) => t.list<ClosureRecord>(CLOSURE_REC), { read: true })).map((x) => x.data).filter((x) => x.status === "Window" && x.exportUntil > now);
  for (const x of open) try {
    const stage = CLOSING_REMINDERS.find((n) => Math.floor((x.exportUntil - now) / DAY) <= n); if (stage === undefined) continue;
    if (await tellClosing(d, `${x.approvalId}:closing-${stage}`, x, "reminder")) done++;
  } catch (e) { failed++; logFailure("cron/tick (closing reminders)", e); }
  return { done, failed };
}

export async function remindErasures(d: Deps): Promise<{ done: number; failed: number }> {
  const now = d.now(); const due = (await pstoreOf(d).tx(CLOSE_SYSTEM, now, (t) => erasureRecords(t), { read: true })).filter((x) => x.status === "Scheduled" && now >= x.dueAt);
  if (!due.length) return { done: 0, failed: 0 }; const supers = await d.plat.superAdmins(""); // read first: a failed read is told by the next run
  const told = []; for (const x of due) if (await tellOnce(d, `${x.approvalId}:due-${Math.floor((now - x.dueAt) / (7 * DAY))}`)) told.push(x);
  if (!told.length) return { done: 0, failed: 0 };
  const oldest = new Date(Math.min(...told.map((x) => x.dueAt))).toISOString().slice(0, 10);
  const what = told.length === 1 ? `An approved account erasure (${told[0].pseudonym}) can be completed since ${oldest}` : `${told.length} approved account erasures can be completed, the oldest since ${oldest}`;
  await tellPeople(d, supers, { link: "/admin/security", text: `${what}. Selvara does not do it by itself: erase now, or cancel with a reason, in Platform Security.`, mail: { t: "erasure-due", count: told.length, since: oldest, link: `${d.site.origin}/admin/security` } });
  for (const x of told) await d.store.audit(systemEntry(now, "privacy.erasure.reminded", `${x.pseudonym} (${x.email}): due since ${new Date(x.dueAt).toISOString().slice(0, 10)}, not completed; ${plural(supers.length, "platform super admin")} reminded; ticket ${x.ticket}`, "Access"));
  return { done: told.length, failed: 0 };
}
