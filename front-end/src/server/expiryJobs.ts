/* Server-only. Outside and privileged access that ends by itself (phase 3a; ROLE_JOURNEYS_REVIEW.md sections 13.4 jobs 16 to 20 and 13.5;
   DECISIONS.md "Role journeys review" item 5). Run by the scheduler (server/scheduler.ts), daily, one company at a time, as "System".
   - The periods are the company's governance settings (lib/governance.ts, area "Outside access" and "Access"), within its plan tier's limits.
   - Every warning goes once per end date (a `job-stamp`, or `warnedFor` on the record); every end is recorded in the company's audit log.
   - A record from before this phase has no end date: the first run gives it one, never less than the warning period ahead, so nobody loses
     access without being warned first.
   - Emails and the end of a membership run after the job's unit of work committed (`JobCtx.after` and `mails`): a failed or conflicting run sends nothing.
   - An email the provider refuses is a failure of the job. It, one over the address's limit and one without a provider are sent by a later
     run (jobStamp.ts); a reminder is in the log as sent only once its email was. One whose result is unknown (no answer in time, or the
     run was killed) is not sent again.
   Recommendations, for compliance review. */
import { settingOf } from "@/lib/governance";
import { isoDayOf, isPrivilegedLevel, isPrivilegedSystem } from "@/lib/rulesWs";
import { SUSPEND_REMIND_DAYS } from "@/lib/suspension";
import { CONTRACTOR_NOTICE_DAYS } from "@/lib/contractors";
import type { Deps } from "./types";
import type { Contractor } from "./ws/people";
import { createHash } from "node:crypto";
import { sendMail, maskEmail, type Template } from "./mail";
import { mailBack, mailRefused, mailTurn, once, UNIT_MAX } from "./jobStamp";
import type { Rec, WsTx } from "./ws/store";
import type { Grant } from "./ws/people";
import { adminSystems } from "./ws/access";
import { ndaUnsettled, settleNda, settings as trustSettings, personAccess, type Account } from "./ws/trust";
import { assignedIds, live as auditLive, sweepAudits, type Audit } from "./ws/audits";
import { modAllowed, recordPath } from "./ws/common";
import { OPEN_Q, type Vendor } from "./ws/vendors";
import type { PortalQuestionnaire } from "./vendorportal";
import { adminsChanged } from "./adminsLeft";
import { afterLeaving, tellContactLeft } from "./billingContact";
import { breakGlassDaily } from "./sso/breakGlass";
import { settleRequirement } from "./sso/planPause";

const DAY = 86_400_000;
/** Warnings before the end (review section 13.5). */
export const WARN_DAYS = { grant: 7, trust: 14, auditor: 7, vendorLink: [7, 2] } as const;

/** What a company's job gets (the scheduler reads it before the unit of work, connGuard.ts). */
export interface ExpiryCtx {
  tenantId: string; company: string;
  members: { id: string; name: string; role: string; email: string; since: number; decidedAt?: number; lastActive?: number; /** 0044 */ manager?: string | null }[];
  /** BP-028: members whose access is suspended, and since when. */ suspended?: { id: string; name: string; since: number }[];
  settings: Record<string, string | number>;
  /** Work for after the unit of work committed that is always done (ending a membership). `left`: the milliseconds the run has left. A number it answers: what failed. */ after: ((d: Deps, left?: () => number) => Promise<void | number>)[];
  /** Its emails, sent then too, for a limited time (`ms`, server/runTime.ts); one not sent in it, or refused by the provider, is a failure of the job. */ mails: JobMail[];
  /** What to record about the emails that ended, in one unit of work after them. */ settle?: ((t: WsTx) => Promise<void>)[];
  /** No email provider is set up: nothing is marked as sent. */ noMail?: boolean;
  /** The job stopped at what one unit of work may do (UNIT_MAX) and has more: it runs again at once, while the run has time. */ more?: boolean;
}
/** An email of a job; `held` records that it never went because the time was up. */
export type JobMail = ((d: Deps, ms: number) => Promise<unknown>) & { held?: () => void };
/** The emails one job asks for in one company in one run: what is left is not stamped as sent, so the next run sends it. Nothing
 *  waits for its email to end: a Trust Center access ends at once, and `endUntold` keeps the email for a later run. */
export const MAILS_MAX = 50;
const day = (ms: number) => isoDayOf(ms);
/** How an email ended: sent, refused by the provider, or not sent for now (over the address's limit, no provider). */
export type MailEnd = "sent" | "refused" | "held";
/** An email of a job. `ended` records how it went; it is not called while that is unknown, nor for an address no email can go to. */
export function mail(c: ExpiryCtx, to: string, m: Template | ((origin: string) => Template), ended: (t: WsTx, how: MailEnd) => Promise<unknown>) {
  const send: JobMail = async (d) => {
    const r = await sendMail(d, to, typeof m === "function" ? m(d.site.origin) : m, { tenantId: c.tenantId, actor: "System", ip: "system" });
    if (r.reason !== "invalid address") c.settle?.push(async (t) => { await ended(t, r.sent ? "sent" : r.reason === "failed" ? "refused" : "held"); });
    if (r.reason === "failed") throw new Error("the email provider refused an email or did not answer");
  };
  send.held = () => { c.settle?.push(async (t) => { await ended(t, "held"); }); };
  c.mails.push(send);
}
const admins = (c: ExpiryCtx) => c.members.filter((m) => m.role === "admin");

/** The holder of a grant hears about their own access while they are an active member, with the page they ask on (Access, else My Work); one
 *  whose role opens neither (an External Auditor) is told without a link. */
async function tellHolder(t: WsTx, id: string | undefined, text: string): Promise<void> {
  const role = id ? (await t.activeRoles([id])).get(id) : undefined; if (id && role) await t.notify(id, text, recordPath(role, "access", "/ws/access"));
}
/** Job 16: a privileged access grant ends after access.privilegedDays; the holder is told 7 days before, and the admins when it ends. */
export async function accessGrantExpiry(t: WsTx, c: ExpiryCtx): Promise<number> {
  const days = settingOf<number>(c.settings, "access.privilegedDays"); const admin = await adminSystems(t); let n = 0;
  const privileged = (g: Grant) => isPrivilegedLevel(String(g.level ?? "")) || isPrivilegedSystem(String(g.system ?? "")) || admin.has(String(g.system ?? "").toLowerCase());
  const recs: Rec<Grant>[] = []; // every grant is read (paging: in batches), and the privileged ones decided here
  await t.scan<Grant>("grant", {}, (b) => { recs.push(...b.filter((r) => r.data.status === "Active" && privileged(r.data))); }, { batch: 1000 });
  for (const rec of recs) {
    if (n >= UNIT_MAX) { c.more = true; break; }
    const g = rec.data;
    const what = `${g.user} → ${g.system} (${g.level})`;
    if (g.until === undefined) {
      const fromGrant = (Date.parse(g.granted) || t.now) + days * DAY;
      g.until = Math.max(fromGrant, t.now + WARN_DAYS.grant * DAY); await t.update("grant", rec.id, g, rec.version);
      await t.audit("access.grant.expiry.set", `${what}: privileged access ends ${day(g.until)} (${days} days, unless granted again)`, "Access", true); n++;
    } else if (g.until <= t.now) {
      await t.remove("grant", rec.id, rec.version);
      await t.audit("access.grant.expired", `${what}: privileged access ran out on ${day(g.until)}; follow-up: confirm removal in the source system`, "Access", true);
      await tellHolder(t, g.userId, `Your privileged access to ${g.system} (${g.level}) ended on ${day(g.until)}. Ask for it again if you still need it.`);
      for (const m of admins(c)) await t.notify(m.id, `Privileged access ran out: ${what}. Confirm it is removed in ${g.system}.`, "/ws/access");
      n++;
    } else if (g.until - t.now <= WARN_DAYS.grant * DAY && g.warnedFor !== g.until) {
      g.warnedFor = g.until; await t.update("grant", rec.id, g, rec.version);
      await tellHolder(t, g.userId, `Your privileged access to ${g.system} (${g.level}) ends on ${day(g.until)}. Ask for it again if you still need it.`);
      n++;
    }
  }
  return n;
}

/** Job 17: a member who has not signed in for member.dormantDays is flagged to the admins, once per period of inactivity. External Auditors
 *  are job 18's. Nobody leaves by this job: the admins decide (People, Offboard), with four-eyes where the role needs it. */
export async function dormantMembers(t: WsTx, c: ExpiryCtx): Promise<number> {
  const days = settingOf<number>(c.settings, "member.dormantDays"); let n = 0;
  for (const m of c.members) {
    if (m.role === "auditor") continue;
    const last = m.lastActive ?? m.decidedAt ?? m.since;
    if (t.now - last < days * DAY || !(await once(t, `dormant:${m.id}:${last}`))) continue;
    await t.audit("member.dormant.flagged", `${m.name} (${m.role}): no sign-in since ${day(last)}, ${days} days or more`, "Access", true);
    for (const a of admins(c)) if (a.id !== m.id) await t.notify(a.id, `${m.name} has not signed in since ${day(last)}. Decide in People whether they still need access.`, "/ws/people");
    n++;
  }
  return n;
}

/** Job 24 (BP-028): a member suspended for SUSPEND_REMIND_DAYS: the admins are reminded, once per suspension, to resume or offboard them.
 *  Nobody is resumed or removed by this job. */
export async function suspendedMembers(t: WsTx, c: ExpiryCtx): Promise<number> {
  let n = 0;
  for (const m of c.suspended ?? []) {
    if (t.now - m.since < SUSPEND_REMIND_DAYS * DAY || !(await once(t, `suspended:${m.id}:${m.since}`))) continue;
    await t.audit("member.suspended.reminder", `${m.name}: suspended since ${day(m.since)}, ${SUSPEND_REMIND_DAYS} days or more`, "Access", true);
    for (const a of admins(c)) await t.notify(a.id, `${m.name} has been suspended since ${day(m.since)}. Resume them in Team, or offboard them in People.`, "/ws/team");
    n++;
  }
  return n;
}

/** Job 25 (BP-017): a contractor's sponsor is told CONTRACTOR_NOTICE_DAYS days before the end date and on the day; one still active after it is
 *  flagged to the sponsor and the admins; the admins get every notice while the sponsor is not an active member (BP-028). Nobody is offboarded by this job. A changed end date gives new notices. */
export async function contractorEnds(t: WsTx, c: ExpiryCtx): Promise<number> {
  const due: Contractor[] = []; const today = day(t.now); const soon = day(t.now + CONTRACTOR_NOTICE_DAYS * DAY); let n = 0;
  await t.scan<Contractor>("contractor", {}, (b) => { due.push(...b.map((x) => x.data).filter((x) => x.endDate && x.endDate <= soon)); }, { batch: 1000 });
  const opens = new Set(c.members.filter((m) => m.role === "admin" || m.role === "owner").map((m) => m.id)); // who can open People
  for (const x of due) {
    const stage = x.endDate! < today ? "after" : x.endDate === today ? "day" : "soon";
    if (!(await once(t, `contractor:${x.id}:${x.endDate}:${stage}`))) continue;
    const link = `/ws/people/${encodeURIComponent(x.id)}`;
    const text = stage === "soon" ? `${x.name}'s engagement (${x.company}) ends on ${x.endDate}. Offboard them then, or ask an admin or owner to set a new end date.`
      : stage === "day" ? `${x.name}'s engagement (${x.company}) ends today. Offboard them, or ask an admin or owner to set a new end date.`
      : `${x.name}'s engagement (${x.company}) ended on ${x.endDate} and they are still active. Offboard them, or set a new end date.`;
    // BP-028: a sponsor whose access is suspended reads nothing here, so the admins are told instead, and why
    const active = c.members.some((m) => m.id === x.sponsorId); const note = active ? "" : ` You are told because their sponsor${x.sponsor ? `, ${x.sponsor},` : ""} is not an active member now.`;
    const to = new Set([...(active ? [x.sponsorId!] : []), ...(stage === "after" || !active ? admins(c).map((a) => a.id) : [])]);
    for (const id of to) await t.notify(id, text + note, opens.has(id) ? link : undefined);
    await t.audit(`contractor.end.${stage === "after" ? "passed" : "reminder"}`, `${x.name}: ends ${x.endDate}; sponsor ${x.sponsor}`, "Access", true); n++;
  }
  return n;
}

/** A day ("2026-01-31") or a stamp ("2026-01-31 23:59") as the UTC instant it ends; 0 when unreadable. */
const endMs = (v: string | undefined) => { if (!v) return 0; const x = Date.parse(v.length === 10 ? `${v}T23:59:59Z` : `${v.replace(" ", "T")}:00Z`); return Number.isFinite(x) ? x : 0; };
/** When each auditor's last engagement access ended, and who still has live access. */
function auditorEnds(audits: Audit[], now: number) {
  const today = isoDayOf(now); const liveIds = new Set<string>(); const last = new Map<string, number>();
  const seen = (id: string | undefined, at: number) => { if (id) last.set(id, Math.max(last.get(id) ?? 0, at)); };
  for (const a of audits) {
    const x = a.access; if (x.status === "none") continue;
    const end = Math.min(x.untilAt ?? endMs(x.until), x.status === "ended" && x.endedAt ? endMs(x.endedAt) : Infinity);
    if (auditLive(a, today, now)) { if (x.auditorId) liveIds.add(x.auditorId); for (const m of x.team ?? []) if (!m.endedAt) liveIds.add(m.auditorId); }
    seen(x.auditorId, end);
    for (const m of x.team ?? []) seen(m.auditorId, m.endedAt ? Math.min(end, endMs(m.endedAt)) : end);
  }
  return { liveIds, last };
}
/** Job 18: engagement access that ran out ends (as when the engagement is opened), and an External Auditor with no live engagement leaves
 *  the company after auditor.idleDays (they and the admins are told 7 days before). */
export async function auditorAccess(t: WsTx, c: ExpiryCtx): Promise<number> {
  await sweepAudits(t);
  const audits = (await t.list<Audit>("audit")).map((r) => r.data); const days = settingOf<number>(c.settings, "auditor.idleDays"); let n = await engagementEnds(t, c, audits);
  const { liveIds, last } = auditorEnds(audits, t.now);
  for (const m of c.members.filter((x) => x.role === "auditor" && !liveIds.has(x.id))) {
    const idleFrom = Math.max(last.get(m.id) ?? 0, m.decidedAt ?? m.since); const ends = idleFrom + days * DAY;
    if (t.now >= ends) {
      if (!(await once(t, `auditor-end:${m.id}:${ends}`))) continue;
      const reason = `No live engagement for ${days} days (since ${day(idleFrom)})`;
      c.after.push(async (d) => {
        await d.dir.expireMember(c.tenantId, m.id, "auditor", reason, d.now(), { at: d.now(), actor: "System", actorId: null, tenantId: c.tenantId, action: "member.auditor.expired", target: `${m.name}: ${reason}`, cat: "Access", space: "ws", ip: "system" });
        await afterLeaving(d, t.actor); await settleRequirement(d, c.tenantId, "system");
      });
      for (const a of admins(c)) await t.notify(a.id, `${m.name}'s External Auditor membership ended: ${reason.toLowerCase()}. Invite them again for a new engagement.`, "/ws/team");
      n++;
    } else if (ends - t.now <= WARN_DAYS.auditor * DAY && (await once(t, `auditor-warn:${m.id}:${ends}`))) {
      await t.notify(m.id, `Your External Auditor membership ends on ${day(ends)}: you have no live engagement. The company can grant access to a new one before then.`);
      for (const a of admins(c)) await t.notify(a.id, `${m.name}'s External Auditor membership ends on ${day(ends)} unless they get access to an engagement.`, "/ws/audits");
      n++;
    }
  }
  return n;
}

/** Job 32: a new Company Owner nobody was told about, and API keys whose creator is no longer an admin, for a change that could not do it then. */
export async function adminsLeftCheck(_t: WsTx, c: ExpiryCtx): Promise<number> { c.after.push(async (d) => { await adminsChanged(d, { tenantId: c.tenantId, id: "" }); }); return 0; }

/** Engagement access that ends within 7 days: its lead, the auditors assigned to it and the person who gave it are told once per end date. That
 *  person is told again when it has ended (sweepAudits tells the auditors), the company admins for one who may not open Audits any more or whom
 *  an older record does not name. Access a person ended, or that ended longer ago than the warning period, is not announced. */
async function engagementEnds(t: WsTx, c: ExpiryCtx, audits: readonly Audit[]): Promise<number> {
  let n = 0; const near = WARN_DAYS.auditor * DAY;
  for (const a of audits) {
    const x = a.access; if (!x.until || a.stage === "Complete") continue;
    const ends = x.untilAt ?? Date.parse(`${x.until}T00:00:00Z`) + DAY; const live = auditLive(a, isoDayOf(t.now), t.now);
    if (live ? ends - t.now > near : x.status !== "ended" || x.endedBy !== "System" || t.now - ends > near) continue;
    if (!(await once(t, `audit-${live ? "ending" : "ended"}:${a.id}:${x.fromAt ?? x.from}:${x.until}`))) continue;
    const link = `/ws/audits/${a.id}`; const giver = c.members.find((m) => m.id === x.grantedById && modAllowed(m.role, "audits") && m.role !== "auditor"); n++;
    if (live) for (const id of assignedIds(a)) await t.notify(id, `Your auditor access to ${a.name} ends on ${x.until}. Record what you still have to before then; if you need more time, ask the company to give access again after that day.`, link);
    const what = `The auditor access ${giver ? "you gave " : ""}to ${a.name} (${x.auditor})`;
    for (const m of giver ? [giver] : admins(c)) await t.notify(m.id, live ? `${what} ends on ${x.until}. If the auditors need more time, give access again after that day.`
      : `${what} ended on ${x.until}. Complete the engagement, or give access again if the auditors need more time.`, link);
  }
  return n;
}

/** Job 28: the billing contact who left, for one that could not be told when their membership ended. */
export async function billingContactLeft(t: WsTx, c: ExpiryCtx): Promise<number> { const a = t.actor; c.after.push((d) => tellContactLeft(d, a)); return 0; }

/** Job 29: "Single sign-on required", its break-glass list and the plan, for what no change settled at once (sso/breakGlass.ts, planPause.ts). */
export async function ssoRequirementPause(_t: WsTx, c: ExpiryCtx): Promise<number> {
  if (settingOf<string>(c.settings, "sso.enforce") !== "off") c.after.push(async (d) => { await breakGlassDaily(d, c.tenantId, "system"); await settleRequirement(d, c.tenantId, "system"); });
  return 0;
}

/** Job 19: a person's Trust Center documents under NDA end after trust.grantDays from their latest approval; they are told 14 days before and
 *  when it ends (a member in the app, a visitor by email). */
export async function trustGrantExpiry(t: WsTx, c: ExpiryCtx): Promise<number> {
  const days = settingOf<number>(c.settings, "trust.grantDays"); let n = 0;
  const page = (await trustSettings(t)).data.publicPage; const link = (origin: string) => (page?.on ? `${origin}/trust/${page.ref}` : "");
  const tell = (account: string, key: string, email: string, stage: "warning" | "ended", until: number) => {
    const text = stage === "warning" ? `Your access to ${c.company}'s Trust Center documents under NDA ends on ${day(until)}. Ask again before then to keep it.` : `Your access to ${c.company}'s Trust Center documents under NDA ended on ${day(until)}.`;
    if (key.startsWith("u:")) return t.notify(key.slice(2), text, "/ws/trust");
    mail(c, email, (origin) => ({ t: "access-ending", what: "trust", stage, company: page?.name || c.company, until: day(until), link: link(origin) }), async (t2, how) => {
      if (how === "sent" || (how === "refused" && !(await mailRefused(t2, `trust-mail:${createHash("sha256").update(`${account}|${key}|${stage}|${until}`).digest("hex")}`)))) return;
      const rec = await t2.get<Account>("trust-account", account); const p = rec?.data.people?.find((x) => x.key === key); if (!rec || !p) return;
      if (stage === "warning") { if (p.warnedFor !== until) return; delete p.warnedFor; } else { if (personAccess(p).length || p.endUntold !== undefined) return; p.endUntold = until; }
      await t2.update("trust-account", account, rec.data, rec.version);
    });
  };
  const room = () => !c.noMail && c.mails.length < MAILS_MAX;
  if (ndaUnsettled((await trustSettings(t)).data, t.now)) c.mails.push((d, ms) => settleNda(d, c.tenantId, ms - 2_000, 10)); // BP-035: a new NDA version whose day has come; it stops by itself before the time is up
  const accounts: Rec<Account>[] = []; await t.scan<Account>("trust-account", {}, (b) => { accounts.push(...b); }, { batch: 1000 });
  for (const rec of accounts) {
    const a = rec.data; if (a.status !== "Active" || !Array.isArray(a.people)) continue; let changed = false;
    for (const p of a.people) {
      const again = personAccess(p).length > 0;
      const old = p.endUntold !== undefined && t.now - p.endUntold > DUE_REMINDER_DAYS * DAY; // too long ago to tell now
      if (p.endUntold !== undefined && (again || old || room())) { if (!again && !old) { await tell(rec.id, p.key, p.email, "ended", p.endUntold); n++; } delete p.endUntold; changed = true; } // access given again since: nothing to tell
      if (!again) continue;
      if (p.until === undefined) { p.until = t.now + Math.max(days, WARN_DAYS.trust) * DAY; changed = true; await t.audit("trust.access.expiry.set", `${a.company}: ${maskEmail(p.email)} keeps their documents until ${day(p.until)}`, "Policy", true); n++; }
      else if (p.until <= t.now) {
        const until = p.until; p.access = []; delete p.warnedFor; changed = true;
        await t.audit("trust.access.expired", `${a.company}: ${maskEmail(p.email)}'s documents under NDA ended on ${day(until)}`, "Policy", true);
        if (p.key.startsWith("u:") || room()) await tell(rec.id, p.key, p.email, "ended", until); else p.endUntold = until;
        n++;
      } else if (p.until - t.now <= WARN_DAYS.trust * DAY && p.warnedFor !== p.until && (p.key.startsWith("u:") ? c.mails.length < MAILS_MAX : room())) {
        p.warnedFor = p.until; changed = true; await tell(rec.id, p.key, p.email, "warning", p.until); n++;
      }
    }
    if (changed) { a.access = [...new Set(a.people.flatMap(personAccess))]; await t.update("trust-account", rec.id, a, rec.version); }
  }
  return n;
}

/** BP-025: an answer date longer ago than this is not reminded (the first run must not email every old questionnaire). */
export const DUE_REMINDER_DAYS = 30;
/** A questionnaire reminder's end: in the company's log once it was sent, put back when it was not. */
const reminded = (key: string, id: string, action: string, text: string) => async (t: WsTx, how: MailEnd) =>
  how === "sent" ? t.audit(action, text, "Vendor", true, { record: { kind: "vendor-questionnaire", id } }) : mailBack(t, key, how === "refused");
/** Job 20: a vendor contact is reminded 7 and 2 days before their questionnaire link stops working, by email (no link: its token is never
 *  stored); at 2 days the person who sent it is told too. BP-025: and once when the answer date has passed without a submission, also when the
 *  link has run out by then (on Regulated both default to 14 days; the email says to ask for a new link), up to DUE_REMINDER_DAYS late and not
 *  for a blocked vendor (one reopened for a clarification only when it was reopened by that date: its answers were in before). */
export async function vendorLinkReminders(t: WsTx, c: ExpiryCtx): Promise<number> {
  let n = 0;
  for (const rec of await t.find<PortalQuestionnaire>("vendor-questionnaire", { status: { in: OPEN_Q } })) {
    const q = rec.data; const p = q.portal;
    if (!p || p.dead || !OPEN_Q.includes(q.status)) continue;
    if (c.mails.length >= MAILS_MAX) break; // the next run goes on
    if (p.due && p.due < day(t.now) && p.due >= day(t.now - DUE_REMINDER_DAYS * DAY) && (q.status === "Sent" || (!!p.clarifyAt && p.clarifyAt <= p.due))
      && (await t.get<Vendor>("vendor", q.vendorId))?.data.gate !== "Blocked") {
      const key = `vdue:${rec.id}:${p.due}`;
      if ((await mailTurn(t, key, c.noMail))?.send) {
        mail(c, p.email, { t: "vendor-invite", company: q.customer || c.company, vendor: q.vendor, link: "", due: p.due, overdue: true },
          reminded(key, rec.id, "vendor.portal.due_reminder", `${q.vendor} (${rec.id}): ${maskEmail(p.email)} reminded, the answers were due ${p.due}`));
        n++;
      }
    }
    if (p.expiresAt <= t.now) continue;
    const left = p.expiresAt - t.now; const stage = WARN_DAYS.vendorLink.filter((s) => left <= s * DAY).pop(); // the most urgent stage reached
    if (stage === undefined) continue;
    const key = `vlink:${rec.id}:${p.expiresAt}:${stage}`; const turn = await mailTurn(t, key, c.noMail); if (!turn) continue;
    if (turn.send) mail(c, p.email, { t: "access-ending", what: "vendor-link", stage: "warning", company: c.company, until: day(p.expiresAt), link: "" },
      reminded(key, rec.id, "vendor.portal.link_reminder", `${q.vendor} (${rec.id}): ${maskEmail(p.email)} reminded, the link stops working ${day(p.expiresAt)}`));
    if (turn.first && stage === 2 && q.sentById) await t.notify(q.sentById, `The questionnaire link for ${q.vendor} stops working on ${day(p.expiresAt)} and it is not submitted yet. Send a new link if needed.`, "/ws/vendors");
    n++;
  }
  return n;
}
