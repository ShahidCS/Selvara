/* Server-only. Review cadences the scheduler keeps (phase 3d; ROLE_JOURNEYS_REVIEW.md section 13.4, jobs 12 to 15, and 34). Run daily, one company
   at a time, as "System", each job in its own unit of work (server/scheduler.ts).
   - Job 12, vendor reassessment: a vendor's next review date (set from its tier's cadence, Vendors settings) is announced 30 days ahead and
     on the day, to the company admins and the person who asked for the vendor. Sending the questionnaire stays a person's step (it needs a
     contact, and its own approvals). BP-025: while the date has passed and no assessment moved it, once a week to the same people, as an
     escalation to every company admin from 14 days late. A person told about several vendors at once gets one notice for them all.
   - Job 13, vendor document expiry: a vendor's certificate or report (Vendors, certificates) is announced 60 and 30 days before it expires
     and on the day, to the admins and the requester, and emailed to the vendor's latest questionnaire contact when there is one. A waived
     certificate is not announced.
   - Job 14, AI system review: an approved AI system's next review (12 months after the last) is announced 30 days ahead and on the day, to
     its owner and the admins.
   - Job 15, access recertification: an access review is opened by the system for privileged accounts every quarter, and for all accounts
     every `access.recertMonths` (governance setting); not when the admins already started one for that scope in the period. The admins
     are told. Completing it follows the usual rules (a review with privileged accounts is completed by someone other than its creator).
   - Job 34, AI agent certification: the company admins are told 14 days before the certification of an agent that acts on its own ends, and
     when it ended and the agent was lowered.
   Every announcement goes once per date and stage (a `job-stamp`), and is in the company's audit log. Recommendations, for compliance
   review. */
import { settingOf } from "@/lib/governance";
import { addMonthsIso, isoDayOf, isPrivilegedLevel, isPrivilegedSystem } from "@/lib/rulesWs";
import { mailBack, mailTurn, once, stamp, UNIT_MAX, unstamped } from "./jobStamp";
import { mail, MAILS_MAX, type ExpiryCtx } from "./expiryJobs";
import { modAllowed } from "./ws/common";
import type { WsTx } from "./ws/store";
import type { Vendor } from "./ws/vendors";
import type { AiSystem } from "./ws/ai";
import { LADDER, sweepCerts, type Agent } from "./ws/assistant";
import { AGENTS_PAGE, certDueSoon, certDueText } from "@/lib/agentCerts";
import type { Grant } from "./ws/people";
import { adminSystems, REVIEW_MAX, type AccessReview } from "./ws/access";
import type { PortalQuestionnaire } from "./vendorportal";

const DAY = 86_400_000;
/** Days before a date at which it is announced (and 0: on the day). */
export const ANNOUNCE = { vendorReview: [30, 0], vendorDoc: [60, 30, 0], aiReview: [30, 0] } as const;
/** Privileged accounts are recertified every quarter, whatever the setting. */
export const PRIVILEGED_RECERT_MONTHS = 3;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const daysTo = (iso: string, now: number) => Math.ceil((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${isoDayOf(now)}T00:00:00Z`)) / DAY);
/** The stage a date is in today: the smallest announcement day it has reached, or null before the first. */
export function stageOf(iso: string, now: number, stages: readonly number[]): number | null {
  if (!ISO.test(iso)) return null; const left = daysTo(iso, now);
  const hit = [...stages].sort((a, b) => a - b).find((s) => left <= s); return hit === undefined ? null : hit;
}
export const admins = (c: ExpiryCtx) => c.members.filter((m) => m.role === "admin");
const member = (c: ExpiryCtx, id: string | undefined) => (id ? c.members.find((m) => m.id === id) : undefined);
/** Who asked for the vendor, when they may be told about its reviews: their role opens Vendors, where the work is done. */
const asker = (c: ExpiryCtx, v: Vendor) => { const m = member(c, v.requestedById); return m && modAllowed(m.role, "vendors") ? m.id : undefined; };
export async function tell(t: WsTx, c: ExpiryCtx, ids: (string | undefined)[], text: string, link?: string) {
  for (const id of new Set(ids.filter((x): x is string => !!x && !!member(c, x)))) await t.notify(id, text, link);
}
const when = (stage: number, iso: string) => (stage === 0 ? `is due (${iso})` : `is due in ${stage} days (${iso})`);

/** BP-025: days late from which the weekly notice is an escalation. */
export const VENDOR_ESCALATE_DAYS = 14;
type VendorDue = { v: Vendor; stage: number; late: number; key: string };
/** The kinds of notice of job 12: the text about one vendor, and the one about several at once. */
const VENDOR_NOTICES: { is: (x: VendorDue) => boolean; one: (x: VendorDue) => string; many: (n: number, names: string) => string }[] = [
  { is: (x) => x.late >= VENDOR_ESCALATE_DAYS, one: (x) => `Escalated to all company admins: vendor ${lateText(x)}`, many: (n, names) => `Escalated to all company admins: ${n} vendor reassessments ${VENDOR_ESCALATE_DAYS} or more days overdue: ${names}. Record a reassessment for each in Vendors.` },
  { is: (x) => x.late >= 7 && x.late < VENDOR_ESCALATE_DAYS, one: (x) => `Vendor ${lateText(x)}`, many: (n, names) => `${n} vendor reassessments 7 or more days overdue: ${names}. Record a reassessment for each in Vendors.` },
  { is: (x) => x.late < 7, one: ({ v, stage }) => `Vendor reassessment ${when(stage, v.nextReview)}: ${v.name} (${v.tier} tier). Send the questionnaire from Vendors.`, many: (n, names) => `${n} vendor reassessments are due now or within ${ANNOUNCE.vendorReview[0]} days: ${names}. Send the questionnaires from Vendors.` },
];
const lateText = ({ v, late }: VendorDue) => `reassessment ${late} days overdue: ${v.name} (${v.tier} tier, due ${v.nextReview}). Record a reassessment in Vendors.`;
/** The first three names, and how many more. */
const someOf = (names: readonly string[]) => `${names.slice(0, 3).map((x) => x.slice(0, 40)).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
/** Job 12: a vendor's reassessment date, 30 days ahead and on the day, then once a week while it is late. A blocked vendor is not announced.
 *  Only the vendors announced are stamped: at most UNIT_MAX in one unit of work, with one notice of a kind for each person. */
export async function vendorReassessment(t: WsTx, c: ExpiryCtx): Promise<number> {
  const due: VendorDue[] = [];
  await t.scan<Vendor>("vendor", {}, (b) => {
    for (const { data: v } of b) {
      const stage = v.gate === "Blocked" ? null : stageOf(v.nextReview, t.now, ANNOUNCE.vendorReview); if (stage === null) continue;
      const late = -daysTo(v.nextReview, t.now); // BP-025: this week's notice only (weeks missed by a stopped scheduler are not sent afterwards)
      due.push({ v, stage, late, key: `vendor-reassess.${v.id}.${v.nextReview}.${late >= 7 ? `w${Math.floor(late / 7)}` : stage}` });
    }
  }, { batch: 500 });
  const all = await unstamped(t, due, (x) => x.key); const now = all.slice(0, UNIT_MAX); if (all.length > now.length) c.more = true;
  for (const { v, stage, late, key } of now) {
    await stamp(t, key); const text = `${v.id} ${v.name} (${v.tier}): reassessment`;
    if (late >= 7) await t.audit(late >= VENDOR_ESCALATE_DAYS ? "vendor.reassessment.escalated" : "vendor.reassessment.overdue", `${text} ${late} days overdue (due ${v.nextReview})`, "Vendor", true);
    else await t.audit("vendor.reassessment.due", `${text} ${when(stage, v.nextReview)}`, "Vendor", true);
  }
  const boss = new Set(admins(c).map((m) => m.id));
  for (const kind of VENDOR_NOTICES) {
    const xs = now.filter(kind.is); if (!xs.length) continue;
    for (const id of new Set([...boss, ...xs.map((x) => asker(c, x.v))])) {
      const mine = boss.has(id ?? "") ? xs : xs.filter((x) => asker(c, x.v) === id);
      if (mine.length > 1) await tell(t, c, [id], kind.many(mine.length, someOf(mine.map((x) => x.v.name))), `/ws/vendors`);
      else await tell(t, c, [id], kind.one(mine[0]), mine[0].late >= 7 ? `/ws/vendors/${encodeURIComponent(mine[0].v.id)}` : `/ws/vendors`);
    }
  }
  return now.length;
}

/** Job 13: a vendor's certificate or report expiring, 60 and 30 days before and on the day; the vendor's latest contact is emailed too. */
export async function vendorDocExpiry(t: WsTx, c: ExpiryCtx): Promise<number> {
  let n = 0;
  await t.scan<Vendor>("vendor", {}, async (b) => {
    for (const { data: v } of b) {
      if (v.gate === "Blocked") continue;
      for (const cert of Array.isArray(v.certs) ? v.certs : []) {
        if (cert.waived) continue;
        const stage = stageOf(cert.expires, t.now, ANNOUNCE.vendorDoc); if (stage === null) continue;
        if (c.mails.length >= MAILS_MAX || n >= UNIT_MAX) return false; // the next run goes on
        const key = `vendor-doc.${v.id}.${cert.id}.${cert.expires}.${stage}`; const turn = await mailTurn(t, key, c.noMail); if (!turn) continue;
        n++;
        const what = stage === 0 ? `expired on ${cert.expires}` : `expires in ${stage} days (${cert.expires})`;
        if (turn.first) await t.audit("vendor.document.expiring", `${v.id} ${v.name}: ${cert.type} ${what}`, "Vendor", true);
        if (turn.first) await tell(t, c, [...admins(c).map((m) => m.id), asker(c, v)], `${v.name}: ${cert.type} ${what}. Ask the vendor for the renewed document.`, `/ws/vendors`);
        if (!turn.send) continue;
        // the vendor's latest questionnaire contact (an address the company already sent to), by its indexed vendor id
        const qs = (await t.find<PortalQuestionnaire>("vendor-questionnaire", { vendorId: v.id })).map((x) => x.data).filter((q) => q.portal?.email);
        const to = qs.sort((a, b2) => String(b2.at).localeCompare(String(a.at)))[0]?.portal?.email;
        if (to) mail(c, to, { t: "vendor-doc-expiry", company: c.company, vendor: v.name, doc: cert.type, expires: cert.expires, expired: stage === 0 }, async (t2, how) => { if (how !== "sent") await mailBack(t2, key, how === "refused"); });
      }
    }
  }, { batch: 500 });
  return n;
}

/** Job 14: an approved AI system's review (12 months after the last), 30 days ahead and on the day. */
export async function aiSystemReview(t: WsTx, c: ExpiryCtx): Promise<number> {
  let n = 0;
  await t.scan<AiSystem>("ai-system", {}, async (b) => {
    const due = b.flatMap(({ data: a }) => {
      if (a.status !== "Approved") return [];
      const next = ISO.test(a.nextReview) ? a.nextReview : ISO.test(a.lastReview) ? addMonthsIso(a.lastReview, 12) : "";
      const stage = stageOf(next, t.now, ANNOUNCE.aiReview); return stage === null ? [] : [{ a, next, stage, key: `ai-review.${a.id}.${next}.${stage}` }];
    });
    for (const { a, next, stage, key } of await unstamped(t, due, (x) => x.key)) {
      if (n >= UNIT_MAX) { c.more = true; return false; }
      n++; await stamp(t, key);
      await t.audit("ai.review.due", `${a.id} ${a.name}: review ${when(stage, next)}`, "AI", true);
      // an owner whose role does not open AI Governance cannot start the review: they are told whom to ask, and the admins hear of it at every stage
      const said = `AI system review ${when(stage, next)}: ${a.name}.`; const owner = member(c, a.ownerId); const opens = !!owner && modAllowed(owner.role, "ai"); const admin = admins(c).map((m) => m.id);
      if (owner && !opens) await tell(t, c, [owner.id], `${said} Ask a company admin to start its review.`, "/ws/work");
      await tell(t, c, [...(opens ? [owner.id] : []), ...(stage === 0 || !opens ? admin : [])], `${said} Start its review in AI Governance.`, `/ws/ai/${encodeURIComponent(a.id)}`);
    }
  }, { batch: 500 });
  return n;
}

/** Job 34: an acting AI agent's certification: its end is told to the company admins 14 days ahead, once for each certification, and an agent
 *  whose certification ended is lowered (and they are told) without waiting for somebody to open the AI Assistant. */
export async function agentCertification(t: WsTx, c: ExpiryCtx): Promise<number> {
  const ids = admins(c).map((m) => m.id); const swept = await sweepCerts(t, ids); if (swept.more) c.more = true; let n = swept.changed;
  const due: { a: Agent; until: number; key: string }[] = [];
  await t.scan<Agent>("agent", { autonomy: { in: LADDER.slice(1) } }, (b) => { for (const { data: a } of b) if (certDueSoon(a.certifiedUntil, t.now)) due.push({ a, until: a.certifiedUntil, key: `agent-cert.${a.id}.${a.certifiedUntil}` }); }, { batch: 500 });
  const all = await unstamped(t, due, (x) => x.key); const now = all.slice(0, UNIT_MAX); if (all.length > now.length) c.more = true;
  for (const { a, until, key } of now) {
    n++; await stamp(t, key); await t.audit("assistant.agent.recertification_due", `${a.name}: certified until ${isoDayOf(until)}`, "System", true);
  }
  if (now.length) await tell(t, c, ids, certDueText(now.map(({ a, until }) => ({ name: a.name, until }))), AGENTS_PAGE);
  return n;
}

/** The period a day falls in, counted in `months` from January 1970 (UTC), and the first day of that period. */
export function periodOf(now: number, months: number): { index: number; start: number } {
  const d = new Date(now); const mi = d.getUTCFullYear() * 12 + d.getUTCMonth(); const index = Math.floor(mi / months); const first = index * months;
  return { index, start: Date.UTC(Math.floor(first / 12), first % 12, 1) };
}

/** Job 15: opens an access review for privileged accounts every quarter, and for all accounts every access.recertMonths. */
export async function accessRecertification(t: WsTx, c: ExpiryCtx): Promise<number> {
  const months = settingOf<number>(c.settings, "access.recertMonths"); const admin = await adminSystems(t); let n = 0;
  const privileged = (g: Grant) => isPrivilegedLevel(String(g.level ?? "")) || isPrivilegedSystem(String(g.system ?? "")) || admin.has(String(g.system ?? "").toLowerCase());
  const reviews: AccessReview[] = []; await t.scan<AccessReview>("access-review", {}, (b) => { reviews.push(...b.map((x) => x.data)); }, { batch: 1000 });
  const runs = [{ scope: "All accounts", every: months, pick: () => true }, { scope: "Privileged accounts only", every: PRIVILEGED_RECERT_MONTHS, pick: privileged }];
  let allOpened = false;
  for (const r of runs) {
    const p = periodOf(t.now, r.every);
    // a review of this scope started in the period (by the admins or the system) counts; an "All accounts" one covers privileged accounts too
    const done = reviews.some((v) => v.at >= p.start && (v.scope === r.scope || v.scope === "All accounts")) || (r.scope !== "All accounts" && allOpened);
    if (!(await once(t, `access-recert.${r.scope === "All accounts" ? "all" : "priv"}.${r.every}.${p.index}`)) || done) continue;
    const grants: Grant[] = []; let over = false;
    await t.scan<Grant>("grant", {}, (b) => {
      for (const g of b) if (g.data.status === "Active" && r.pick(g.data)) { if (grants.length >= REVIEW_MAX) { over = true; return false; } grants.push(g.data); }
      return true;
    }, { batch: 1000 });
    const name = `Scheduled recertification, ${r.scope.toLowerCase()}, ${isoDayOf(t.now)}`;
    if (over) {
      await t.audit("access.review.refused", `${name}; by System; more than ${REVIEW_MAX} account(s) in scope; nothing frozen`, "Access", true);
      await tell(t, c, admins(c).map((m) => m.id), `The scheduled access recertification (${r.scope.toLowerCase()}) has more than ${REVIEW_MAX} accounts. Start reviews on selected accounts in Access.`, `/ws/access`);
      continue;
    }
    if (!grants.length) continue;
    const id = `REV-${await t.next("access-review", 100)}`;
    await t.insert("access-review", id, { id, name, scope: r.scope, status: "Open", createdBy: "System", createdById: "", at: t.now,
      accounts: grants.map((g, i) => ({ id: `${id}-${i + 1}`, grantId: g.id, userId: g.userId, user: g.user, system: g.system, level: g.level, decision: "" })) } satisfies AccessReview);
    await t.audit("access.review.created", `${name}; by System; ${r.scope}; ${grants.length} account(s) frozen`, "Access", true, { record: { kind: "access-review", id } });
    await tell(t, c, admins(c).map((m) => m.id), `Access recertification ${id} opened: ${grants.length} account(s), ${r.scope.toLowerCase()}. Decide Keep or Revoke for each in Access.`, `/ws/access`);
    n++; if (r.scope === "All accounts") allOpened = true;
  }
  return n;
}
