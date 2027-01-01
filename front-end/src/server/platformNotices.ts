/* Server-only. Who is told about the platform's decisions (docs/security/SOD_MATRIX.md section 2; owner decisions of 2026-12-29):
   - a request that waits for a platform super admin (a four-eyes platform request, or a company's people decision sent to Selvara because it
     has no second admin, or nobody else who could approve a member's reset): every active super admin except its requester, in the app and by email, and again when half and 90 percent of its
     time has passed (scheduler.ts job 33). A request with a named approver goes to that person only;
   - its outcome (approved, rejected or ran out): the platform person who asked, in the app, never for a request they withdrew;
   - a company's request for another plan: the super admins; its answer: the company's Company Admins and Billing admins;
   - an approved change of a company's plan tier or locks: its Company Admins.
   A company is named by its code and name only: never its records, and never the person or the address a company's request is about. One
   company's or one colleague's requests cost a super admin at most three emails an hour, and one company's at most ten notices: each address
   has one allowance of emails (mail.ts), and every request stays in its list. Each is sent once (`tellOnce`: marked before it is sent, so two requests or two runs at once, or a run that was cut short, never send it twice).
   Called once the change has committed, outside any unit of work (ws/connGuard.ts); a failure to tell is logged and never fails the change. */
import { randomUUID } from "node:crypto";
import { logFailure } from "./errors";
import { sendMail, type Template } from "./mail";
import type { ApprovalRow } from "./directory";
import { type AssistRequest, type NewPlatformApproval } from "./platform";
import { sendWithin, Turns } from "./runTime";
import type { AuditRow, Deps } from "./types";
import { noticeLink } from "./ws/store";
import { governanceDiff, TIER_LABEL, type PlatformGovernance } from "@/lib/governance";
import { isAssistedReset } from "@/lib/assistedReset";
import { RECOVERY_ADMIN } from "@/lib/passwordRecovery";
import { TEAM_REQUESTS } from "@/lib/requestPath";
import { EXPORT_KIND } from "./adminlog";

const TOLD = "platform-told"; const TOLD_MS = 7 * 86_400_000; const SEND_MS = 8_000;
/** True for the first caller only, for a week: nothing it announces lives longer (requests expire within 72 hours). */
export async function tellOnce(d: Deps, key: string): Promise<boolean> {
  if (await d.store.kvGet(TOLD, key)) return false;
  if ((await d.store.hit(`${TOLD}-now`, key, 3600_000)) !== 1) return false;
  await d.store.kvSet(TOLD, key, 1, TOLD_MS); return true;
}
/** What follows a change that has committed: a failure is logged and never fails the change. */
export const quiet = async (what: string, f: () => Promise<void>) => { try { await f(); } catch (e) { logFailure(`platform notices (${what})`, e); } };

/** A notice in the app and, with `mail`, an email to each of these people who still has an active account. */
export async function tellPeople(d: Deps, ids: readonly string[], n: { text: string; link: string; tenantId?: string | null; mail?: Template; actor?: string; ip?: string }): Promise<void> {
  await sendWithin([...new Set(ids)].map((id) => async () => {
    const p = await d.store.profileById(id); if (p?.status !== "Active") return;
    await d.store.insertNotice({ id: randomUUID().replace(/-/g, "").slice(0, 12), userId: id, at: d.now(), text: n.text.slice(0, 500), link: noticeLink(n.link), ...(n.tenantId ? { tenantId: n.tenantId } : {}) }).catch((e) => logFailure("platform notices (notice)", e));
    if (n.mail) await sendMail(d, p.email, n.mail, { tenantId: n.tenantId ?? null, actor: n.actor ?? "System", ip: n.ip ?? "system" });
  }), SEND_MS, (e) => logFailure("platform notices", e));
}

/** Where a kind of platform request is listed, for both sides. */
const MFA_KINDS = ["mfa-reset-admin", RECOVERY_ADMIN];
const pageOf = (kind: string) => (MFA_KINDS.includes(kind) ? "/admin/mfa" : kind === EXPORT_KIND ? "/admin/adminlog" : "/admin/customers/requests");
export type WaitStage = "new" | "half" | "last";
/** What the requests of one source may cost a super admin in an hour (`from`: a colleague, or a company). */
const MAILS_AN_HOUR = 3, NOTICES_AN_HOUR = 10;
interface Waiting { id: string; from: { id: string; company: boolean }; /** says what waits, a whole sentence */ text: string; /** the email's line */ what: string; requestedBy: string; named?: string; expiresAt: number; path: string }
const until = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
async function tellWaiting(d: Deps, w: Waiting, stage: WaitStage, by: { name: string; ip: string } = { name: "System", ip: "system" }): Promise<void> {
  const supers = (await d.plat.superAdmins("")).filter((x) => x !== w.requestedBy && (!w.named || x === w.named)); if (!supers.length) return;
  if (!(await tellOnce(d, `${w.id}:${stage}`))) return;
  const n = await d.store.hit(`${TOLD}-from`, w.from.id, 3600_000); if (w.from.company && n > NOTICES_AN_HOUR) return;
  await tellPeople(d, supers, { text: `${stage === "new" ? "" : "Reminder: "}${w.text} It expires ${until(w.expiresAt)}.`, link: w.path, actor: by.name, ip: by.ip,
    ...(n > MAILS_AN_HOUR ? {} : { mail: { t: "platform-waiting", what: w.what, reminder: stage !== "new", expires: until(w.expiresAt), link: `${d.site.origin}${w.path}` } as const }) });
}

/* ---------- requests of the platform's own ---------- */
type Asked = Pick<ApprovalRow, "id" | "kind" | "title" | "requestedBy" | "requestedByName" | "payload" | "expiresAt">;
const ofPlatform = (a: Asked): Waiting => ({ id: a.id, from: { id: a.requestedBy, company: false }, text: `${a.requestedByName || "A colleague"} asks for a decision: ${a.title.slice(0, 300)}.`, what: `${a.requestedByName || "A colleague"} asked for a decision that another platform super admin makes`,
  requestedBy: a.requestedBy, named: typeof a.payload.named === "string" ? a.payload.named : undefined, expiresAt: a.expiresAt, path: MFA_KINDS.includes(a.kind) ? "/admin/mfa" : "/admin/customers/requests" });
/** Makes a platform request and tells whoever may decide it. */
export async function requestDecision(d: Deps, by: { id: string; person: string }, a: NewPlatformApproval, at: number, entry: AuditRow): Promise<string> {
  const id = await d.plat.requestApproval(by.id, a, at, entry);
  await quiet("request", () => tellWaiting(d, ofPlatform({ id, kind: a.kind, title: a.title, requestedBy: by.id, requestedByName: by.person, payload: a.payload, expiresAt: at + a.ttlMs }), "new", { name: by.person, ip: entry.ip }));
  return id;
}
/** Tells the platform person who asked, while they are platform staff, how it was decided: the title, the outcome, who decided and the reason. */
export async function tellOutcome(d: Deps, a: Pick<ApprovalRow, "id" | "kind" | "title" | "requestedBy">, outcome: "approved" | "rejected" | "expired", decided?: { by: string; reason: string }): Promise<void> {
  await quiet("outcome", async () => {
    if (!(await d.dir.platformRole(a.requestedBy)) || !(await tellOnce(d, `${a.id}:${outcome}`))) return;
    const title = a.title.slice(0, 200);
    await tellPeople(d, [a.requestedBy], { link: pageOf(a.kind), text: outcome === "expired" ? `Your request ran out before anybody decided it: ${title}. Ask again if it is still needed.`
      : `${decided?.by || "A platform super admin"} ${outcome} your request: ${title}. Reason: ${decided?.reason.slice(0, 200) ?? ""}` });
  });
}

/* ---------- a company's request that Selvara decides ---------- */
const ASSIST_WHAT: Record<string, string> = { "team-invite": "an invitation", "team-role": "a role change", "team-owner": "a new Company Owner", "team-setting": "a change of single sign-on", "mfa-reset-member": "the MFA reset of a member", "password-recovery-member": "the password recovery of a member" };
const ofCompany = (a: Pick<AssistRequest, "id" | "company" | "ref" | "kind" | "requestedBy" | "expiresAt">): Waiting => {
  const what = `${a.company.slice(0, 80)} (${a.ref}) has ${isAssistedReset(a.kind) ? "nobody else who could approve it" : "no second admin"} and asks Selvara to decide ${ASSIST_WHAT[a.kind] ?? "a request"}`;
  return { id: a.id, from: { id: a.ref, company: true }, text: `${what}.`, what, requestedBy: a.requestedBy, expiresAt: a.expiresAt, path: "/admin/customers/assisted" };
};
export const tellAssistWaiting = (d: Deps, a: Parameters<typeof ofCompany>[0], by: { name: string; ip: string }) => quiet("company request", () => tellWaiting(d, ofCompany(a), "new", by));

/** The company has an admin of its own who can decide it now: whoever asked reads what to do, once, when Selvara staff meet the request. */
export const tellNowYours = (d: Deps, a: Pick<AssistRequest, "id" | "tenantId" | "kind" | "title" | "requestedBy">) => quiet("company request", async () => {
  if (!(await d.dir.admins(a.tenantId, "")).includes(a.requestedBy) || !(await tellOnce(d, `${a.id}:now-yours`))) return;
  const reset = isAssistedReset(a.kind); await tellPeople(d, [a.requestedBy], { tenantId: a.tenantId, link: reset ? "/ws/people" : TEAM_REQUESTS,
    text: `Your company can now decide it: ${a.title.slice(0, 200)}. ${reset ? "Ask again and name an approver: this request is then withdrawn." : "Withdraw this request and ask again, and another company admin decides it instead of Selvara."}` });
});

/* ---------- reminders (scheduler.ts job 33) ---------- */
/** The stage a request is in: 90 percent, half, or neither yet. */
export const stageOf = (a: { createdAt: number; expiresAt: number }, now: number): WaitStage | null => {
  if (now >= a.expiresAt) return null; const f = (now - a.createdAt) / Math.max(1, a.expiresAt - a.createdAt); return f >= 0.9 ? "last" : f >= 0.5 ? "half" : null;
};
export async function remindWaiting(d: Deps, turns: Turns = new Turns()): Promise<{ done: number; failed: number }> {
  const reader = (await d.plat.superAdmins("")).at(0); if (!reader) return { done: 0, failed: 0 }; // read as one of the people who may see them
  const now = d.now(); let done = 0, failed = 0;
  const due = [...(await d.plat.approvals(reader)).filter((a) => a.status === "Pending").map((a) => ({ w: ofPlatform(a), stage: stageOf(a, now) })), ...(await d.plat.assistRequests(reader, now)).map((a) => ({ w: ofCompany(a), stage: stageOf(a, now) }))];
  for (const x of due) {
    if (turns.time() <= 0) break;
    if (x.stage) try { if (!(await d.store.kvGet(TOLD, `${x.w.id}:${x.stage}`))) { await tellWaiting(d, x.w, x.stage); done++; } } catch (e) { failed++; logFailure("cron/tick (decision reminders)", e); }
  }
  return { done, failed };
}

/* ---------- plan requests ---------- */
export const tellPlanRequested = (d: Deps, x: { id: string; company: string; plan: string; keep: boolean }, by: { name: string; ip: string }) => quiet("plan request", async () => {
  if (!(await tellOnce(d, `${x.id}:new`))) return; const what = `${x.company.slice(0, 80)} ${x.keep ? `asks to keep the ${x.plan.slice(0, 40)} plan` : `asks for the ${x.plan.slice(0, 40)} plan from its next billing period`}`;
  await tellPeople(d, await d.plat.superAdmins(""), { text: `${what}. Accept or decline it in Billing, Plan requests.`, link: "/admin/billing/plans", actor: by.name, ip: by.ip,
    mail: { t: "platform-waiting", what, reminder: false, expires: "", link: `${d.site.origin}/admin/billing/plans` } });
});
export const tellPlanAnswer = (d: Deps, x: { id: string; tenantId: string; plan: string; accepted: boolean; reason: string; from: string; keep: boolean; coming: string | null }, ip: string) => quiet("plan answer", async () => {
  if (!(await tellOnce(d, `${x.id}:answer`))) return;
  const people = (await d.dir.members(x.tenantId, "", "Active")).filter((m) => m.role === "admin" || m.role === "billing").map((m) => m.userId);
  const company = (await d.dir.joinPolicy(x.tenantId)).company; const plan = x.plan.slice(0, 40); const coming = x.coming?.slice(0, 40);
  const answer = !x.keep ? (x.accepted ? `Selvara accepted the change to the ${plan} plan. It applies from the next billing period` : `Selvara declined the change to the ${plan} plan. ${coming ? `The change to ${coming} still applies from the next billing period` : "Your plan stays as it is"}`)
    : x.accepted ? `Selvara accepted that you keep the ${plan} plan${coming ? `. The change to ${coming} is cancelled` : ""}` : `Selvara declined keeping the ${plan} plan${coming ? `. The change to ${coming} still applies from the next billing period` : ""}`;
  await tellPeople(d, people, { tenantId: x.tenantId, link: "/ws/billingws", actor: "Platform", ip,
    text: `${answer}${x.accepted && !x.keep ? ` (${x.from})` : ""}. Reason: ${x.reason.slice(0, 200)}`,
    mail: { t: "plan-answered", company, answer: `${answer}.`, accepted: x.accepted, link: `${d.site.origin}/ws/billingws` } });
});

/* ---------- a company's plan tier and locks ---------- */
/** Its active Company Admins, once the change has applied: the old and the new tier and how many settings are locked, never who asked or why. A
 *  suspended company's admins read the notice when it is active again; no email goes to them. */
export const tellGovernance = (d: Deps, x: { id: string; tenantId: string; company: string; active: boolean; from: PlatformGovernance; to: PlatformGovernance }, ip: string) => quiet("governance", async () => {
  const g = governanceDiff(x.from, x.to); const tier = g.from !== g.to; if (!tier && !g.released.length && !g.locks.some((l) => l.isNew)) return;
  if (!(await tellOnce(d, `${x.id}:governance`))) return;
  const n = g.locks.length; const company = x.company.slice(0, 80);
  const what = tier ? `Selvara changed the plan tier of ${company} from ${TIER_LABEL[g.from]} to ${TIER_LABEL[g.to]}${n ? `, and locks ${n} setting${n === 1 ? "" : "s"}` : ""}.` : `Selvara changed which settings it locks for ${company}: ${n || "none"} locked now.`;
  const admins = (await d.dir.members(x.tenantId, "", "Active")).filter((m) => m.role === "admin").map((m) => m.userId);
  await tellPeople(d, admins, { tenantId: x.tenantId, link: "/ws/team/governance", actor: "Platform", ip, text: `${what} Read what applies now in Team & Rules, Governance.`,
    ...(x.active ? { mail: { t: "governance-changed", company, tier, what, link: `${d.site.origin}/ws/team/governance` } as const } : {}) });
});
