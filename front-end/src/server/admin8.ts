/* Server-only. The Admin Console's billing, exchange rates and tax, admin-level MFA resets and sign-in blocks (production programme group 8a).
   Platform staff only: support reads (and may ask for an MFA reset), and only a platform super admin with a live elevation changes anything.
   Rules (docs/security/SOD_MATRIX.md, the Billing, Rates and MFA rows; decisions in docs/architecture/PRODUCTION_PROGRAMME.md, group 8):
   - Credits, refunds and manual "paid" marks above USD 1,000 (or in a currency without an applied rate), every write-off, every void (owner
     decision 2026-12-06: the same dual control as a write-off, whatever the amount), every price-list change, releasing a held rate and every
     rate or tax override are requests another elevated super admin approves. Below the threshold one elevated super admin applies a credit,
     a refund or a manual "paid" mark. Every action needs a reason (15 characters) and a ticket.
   - Rejecting a held rate keeps the rate in force (safe direction): one elevated super admin, with a reason.
   - An admin-level MFA reset (a company admin or owner who lost their authenticator) is asked by support or an elevated super admin, after
     three identity checks, with a ticket and a named second super admin, who alone decides it. On approval the person's authenticators and
     recovery codes are removed and every session ends; they and the company's log are told.
   - Another active Company Admin confirms the request, never a Process Owner. When the company has none, one of three contacts on record does
     (owner decisions 2026-12-29 and 2026-12-30, lib/soleAdmin.ts); the named second person still decides.
   - Sign-in blocks are listed for staff and lifted by an elevated super admin with a reason.
   Everything is written to the platform's log; billing changes to a company also to the company's own log. */
import { scalarText } from "@/server/text";
import { mailConfigured, sendMail } from "./mail";
import { reasonBlock } from "@/lib/rules";
import { requestedText } from "@/lib/requestReason";
import { applyFinance, contactSince, appliedRate, billingStop, BILLING_STOPPED, twoDecimals, type Payments, stripeSignatureOk, DAY, FINANCE_DUAL_USD_CENTS, financeBlock, issueFor, METHODS, money, outstanding, priceList, ratesOf, readFeeds, judge, REFERENCE_RATES, shown, stripeFromEnv, usdCents, CYCLES,
  type Account, type Entry, type FinanceKind, type Invoice, type PriceList, type Rate } from "./billing";
import type { Ctx, Req, Res } from "./core";
import type { ApprovalRow } from "./directory";
import type { Tx } from "./db";
import type { PActor, PTx, PlatStore } from "./platstore";
import type { AuditRow, Deps } from "./types";
import { WsConflict, WsRefused } from "./ws/store";
import { applyPurgeDeletion, cronSecretOf, enableBlock, PURGE_KIND, purgeState, runSummary, switchOff, type PurgeReport } from "./purge";
import { applyErasure, blockForErasure, cancelErasure, completeErasure, ERASE_KIND, eraseBlock, erasureReasonBlock, erasureRecords, listErasures, pseudonymOf, requestErasure } from "./erasure";
import { applyCancelClose, applyClose, CANCEL_CLOSE_KIND, CLOSE_KIND, EXPORT_WINDOW_MS, listClosures, openClosure, pstoreOf as closurePstore } from "./closure";
import { recordRanOut, sweepPlatform } from "./expiry";
import { requestDecision, tellPlanAnswer } from "./platformNotices";
import { tellClosure } from "./closureNotices";
import { contactLeft } from "./billingContact";
import { closeHoldBlock, heldLabels } from "@/lib/retention";
import { jobsView } from "./scheduler";
import { brokenChains, CHAIN_CLEAR_KIND } from "./auditChainJob";
import { companiesToldOfReset, removePasskeysOnReset, resetKeepsPasskeys, type ResetTold } from "./mfaReset";
import { endRecoveryLink, recoveryEnds, recoveryLinkOf, recoveryMailBlock, recoveryRefusal, sendRecoveryLink } from "./passwordRecovery";
import { RECOVERY, RECOVERY_ADMIN, RECOVERY_NOT_SENT, RECOVERY_REASONS } from "@/lib/passwordRecovery";
import { billingBlock, BY_COMPANY_ADMIN, checksText, confirmationOf, CONTACT_CHECKS, CONTACT_ENDED, contactEnded, HAS_SPONSOR, holdsPhone, keptConfirmation, NEEDS_CONTACT, NO_PHONE, SPONSOR_GONE, SPONSOR_SINCE, type BillingOnRecord, type Confirmation, type ConfirmationInput } from "@/lib/soleAdmin";
import { sameMailbox } from "@/lib/billingContact";
import { EXPORT_GRANT, EXPORT_KIND, type ExportGrant } from "./adminlog";
import { addOnName, addOnOn, isAddOn } from "@/lib/vendorQuestions";
import { elevationSession } from "./platform";
import { settleRequirement } from "./sso/planPause";

type H = (d: Deps, r: Req) => Promise<Res>;
export interface Admin8Helpers { signed: (h: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => H; entry: (d: Deps, r: Req, p: Ctx["p"], a: Ctx["a"], action: string, target: string) => AuditRow }
const ok = (body?: unknown): Res => ({ status: body === undefined ? 204 : 200, body });
const err = (status: number, error: string): Res => ({ status, body: { error } });
const s = (v: unknown, max = 300) => scalarText(v).slice(0, max).trim();
export const TICKET = /^[A-Z]{2,6}-\d{1,6}$/; const HOUR = 3600_000; const MIN_REASON = 15;
const ELEVATE = "Elevate to make changes.";
const addOnText = (a: PriceList["addOns"]) => (a && Object.keys(a).length ? `; add-ons: ${Object.entries(a).map(([k, v]) => `${addOnName(k)} ${money(v.monthly, "USD")}/month`).join(", ")}` : "");
const FINANCE_TITLE: Record<FinanceKind, string> = { credit: "Credit", refund: "Refund", markpaid: "Mark paid", writeoff: "Write off", void: "Void" };
const MFA_LOOKUPS = 300;
export const MFA_CHECKS = ["call-back", "sponsor", "id"]; export const MFA_REASONS = ["Lost or replaced phone", "Authenticator app removed", "Security key lost", "Locked out after device reset"];
const pstoreOf = (d: Deps): PlatStore => closurePstore(d);
const actorOf = (c: Ctx, r: Req): PActor => ({ id: c.p.id, name: c.p.person, ip: r.ip });
/** Runs a change: in the approval's own transaction (Pg), or in a unit of work of its own (the in-memory stand-in). */
const within = <T,>(d: Deps, q: Tx | null, a: PActor, work: (t: PTx) => Promise<T>) => (q ? work(pstoreOf(d).over(q, a, d.now())) : pstoreOf(d).tx(a, d.now(), work));
const answer = async (f: () => Promise<Res>): Promise<Res> => { try { return await f(); } catch (e) { if (e instanceof WsRefused) return err(e.status, e.message); if (e instanceof WsConflict) return err(409, e.message); throw e; } };
const meta = (r: Req) => { const reason = s(r.body.reason); const ticket = s(r.body.ticket, 12).toUpperCase(); return { reason, ticket, bad: reason.length < MIN_REASON ? `Give a reason of at least ${MIN_REASON} characters.` : !TICKET.test(ticket) ? "Enter a ticket reference such as FIN-1234." : null }; };
const minor = (v: unknown) => { const n = Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) && n > 0 && n <= 1e10 ? Math.round(n * 100) : 0; };
const invoiceView = (i: Invoice, now: number) => ({ ...i, status: shown(i, now), outstanding: outstanding(i), due: new Date(i.dueAt).toISOString().slice(0, 10), issued: new Date(i.issuedAt).toISOString().slice(0, 10) });

/* ---------------- a company's only admin (lib/soleAdmin.ts) ---------------- */
type Resettable = Awaited<ReturnType<Deps["plat"]["mfaResetPeople"]>>;
/** Whether the company has another active Company Admin, who confirms the request (a Process Owner does not count). */
const hasSponsor = (people: Resettable, tenantId: string, userId: string) => people.some((x) => x.tenantId === tenantId && x.userId !== userId && x.role === "admin");
/** The names of the company's people whose access is suspended or ended, but for one who has it under another account. */
async function endedNames(d: Deps, tenantId: string): Promise<string[]> {
  const active = (await d.dir.members(tenantId, "", "Active")).map((m) => m.person); const names = [...(await d.dir.members(tenantId, "", "Suspended")).map((m) => m.person), ...(await d.dir.leavers(tenantId, "")).names];
  return names.filter((x) => !contactEnded(x, active));
}
/** The billing contact on record, and whether they left or are suspended. Read outside any open unit of work (connGuard.ts). */
async function billingOnRecord(d: Deps, by: PActor, tenantId: string): Promise<BillingOnRecord | null> {
  const rec = await pstoreOf(d).tx(by, d.now(), (t) => t.get<Account>("billing-account", tenantId), { read: true }); if (!rec) return null;
  return { ...rec.data.contact, since: contactSince(rec, d.now()), left: !!(await contactLeft(d, { tenantId, id: "" }, rec.data)),
    suspended: (await d.dir.members(tenantId, "", "Suspended")).some((m) => sameMailbox(m.email, rec.data.contact.email)), reference: `Billing account ${rec.data.ref}` };
}
/** Why whoever confirmed the request, a colleague or a contact on record, no longer counts at the approval, or null. */
async function contactStale(d: Deps, p: Record<string, unknown>, people: Resettable, deciderId: string): Promise<string | null> {
  const c = keptConfirmation(p); const tenantId = String(p.tenantId); const userId = String(p.userId); const sponsor = hasSponsor(people, tenantId, userId);
  if (!c) return sponsor ? null : SPONSOR_GONE; if (sponsor) return SPONSOR_SINCE;
  if (contactEnded(c.name, await endedNames(d, tenantId))) return CONTACT_ENDED;
  if (c.kind !== "billing") return null;
  const person = people.find((x) => x.userId === userId && x.tenantId === tenantId); const b = await billingOnRecord(d, { id: deciderId, name: "", ip: "" }, tenantId);
  return b && b.name !== c.name ? "The billing contact was changed since this was requested." : billingBlock(b, { name: person?.person ?? "", email: person?.email ?? "" }, d.now());
}

/* ---------------- what an approved group 8 request does (in the decision's transaction) ---------------- */
/** What an approved request checks in the directory and the platform (pool connections of their own), read before the decision's
 *  transaction (connGuard.ts) for one request. The decision refuses with `block` before anything changes. */
/** `keepPasskeys` (GAP-076): an MFA reset keeps the person's passkeys only when they are a platform super admin (read here, before).
 *  `told`: the companies whose log and admins are told of an MFA reset. */
export interface Group8Check { id: string; block: string | null; keepPasskeys?: boolean; told?: ResetTold[] }
export async function group8Check(d: Deps, a: ApprovalRow, deciderId: string): Promise<Group8Check> {
  const p = a.payload as Record<string, unknown>;
  // the person may still be erased: left every company, not platform staff, not erased already (the database checks again at completion)
  if (a.kind === ERASE_KIND) { const bad = await eraseBlock(d, String(p.userId)); return { id: a.id, block: bad ? `${bad} Reject this request.` : null }; }
  // still an active admin or owner of that company, or a member of it and of another, when it is applied (a person who left or changed role is not reset this way)
  if (a.kind === "mfa-reset-admin") {
    const userId = String(p.userId); const tenantId = String(p.tenantId);
    const people = await d.plat.mfaResetPeople(deciderId); const still = people.some((x) => x.userId === userId && x.tenantId === tenantId);
    const bad = still ? await contactStale(d, p, people, deciderId) : `${p.person} is no longer an admin or owner of ${p.company}, or a member of it and of another company.`;
    return { id: a.id, block: bad ? `${bad} Reject this request.` : null,
      keepPasskeys: await resetKeepsPasskeys(d, userId), told: still ? await companiesToldOfReset(d, userId, { tenantId, company: String(p.company) }) : [] };
  }
  if (a.kind === RECOVERY_ADMIN) {
    const userId = String(p.userId); const tenantId = String(p.tenantId);
    const people = await d.plat.mfaResetPeople(deciderId); const still = people.some((x) => x.userId === userId && x.tenantId === tenantId);
    const bad = !still ? `${p.person} is no longer an admin or owner of ${p.company}, or a member of it and of another company.` : (await contactStale(d, p, people, deciderId)) ?? (await recoveryRefusal(d, userId, tenantId, true, "platform"));
    return { id: a.id, block: bad ? `${bad} Reject this request.` : recoveryMailBlock(d), told: bad ? [] : await companiesToldOfReset(d, userId, { tenantId, company: String(p.company) }) };
  }
  // owner decision 2026-12-05: an export goes only to platform staff; one who left since asking gets nothing
  if (a.kind === EXPORT_KIND) return { id: a.id, block: (await d.dir.platformRole(a.requestedBy)) ? null : `${a.requestedByName || "The requester"} is no longer platform staff. Reject this request.` };
  return { id: a.id, block: null };
}
/** Applies an approved request in the decision's transaction. Returns what goes once the decision has committed, if anything (the caller
 *  runs it then, admin.ts): the admin MFA reset's email, whose entry in the company's log is written on another connection and would wait
 *  for the chain lock the decision holds after its own entry there (connGuard.ts). What it returns, if anything, is what the approver should know. */
export async function applyGroup8(d: Deps, q: Tx | null, a: ApprovalRow, approvers: string, decider: PActor, checked: Group8Check): Promise<(() => Promise<string | void>) | undefined> {
  const p = a.payload as Record<string, unknown>; const by = `requested by ${a.requestedByName}; approved by ${approvers}`;
  if (checked.id !== a.id) throw new WsRefused("This request cannot be applied here.", 409); // deny by default: checked before the decision, for this request
  if (checked.block) throw new WsRefused(checked.block, 409);
  if (a.kind === ERASE_KIND) {
    // the record and its entry first (they fail before anything changes), then the account is blocked and its sessions end: safe to repeat
    // if the decision is retried, and a failure rolls the decision back
    const userId = await within(d, q, decider, (t) => applyErasure(t, a, approvers, pseudonymOf(d, String(p.userId))));
    await blockForErasure(d, userId, d.now()); return undefined;
  }
  if (a.kind === PURGE_KIND) { await within(d, q, decider, (t) => applyPurgeDeletion(t, a, approvers)); return undefined; }
  if (a.kind === EXPORT_KIND) {
    // owner decision 2026-12-05: the approval grants the requester one download within 24 hours (admin.ts exportDownload takes it, once). The
    // download also reads this request again and refuses unless it is approved, so a grant left by a decision that did not commit opens nothing.
    await d.store.kvSet(EXPORT_GRANT.NS, a.id, { requestedBy: a.requestedBy, approvedAt: d.now() } satisfies ExportGrant, EXPORT_GRANT.MS); return undefined;
  }
  if (a.kind === CLOSE_KIND) { await within(d, q, decider, (t) => applyClose(d, q, t, a, approvers, decider.id!)); return () => tellClosure(d, String(p.companyId), "approved"); }
  if (a.kind === CANCEL_CLOSE_KIND) { await within(d, q, decider, (t) => applyCancelClose(d, q, t, a, approvers, decider.id!)); return () => tellClosure(d, String(p.companyId), "cancelled"); }
  if (a.kind === CHAIN_CLEAR_KIND) {
    const scope = String(p.scope);
    await within(d, q, decider, async (t) => {
      if (!(await d.plat.auditChainClear(q, decider.id!, scope, Number(p.foundAt), t.now))) throw new WsRefused("This chain's broken record was ended or found again since this was requested. Reject this request.", 409);
      await t.audit("platform.audit.chain.cleared", `${p.ref}: broken at entry ${p.n} (${p.why}), found ${new Date(Number(p.foundAt)).toISOString().slice(0, 10)}, recorded as repaired; the next daily run verifies the whole chain; ticket ${p.ticket}; reason: ${p.reason}; ${by}`, "System");
    });
    return async () => { await d.store.kvDel("chaintold", scope); }; // the company's admins are told again if it is found broken again
  }
  if (a.kind.startsWith("billing.") && a.kind !== "billing.pricing") {
    await within(d, q, decider, async (t) => {
      const rec = await t.get<Invoice>("billing-invoice", String(p.invoiceId)); if (!rec) throw new WsRefused("The invoice no longer exists.", 409);
      const kind = a.kind.slice(8) as FinanceKind; const amount = kind === "void" ? 0 : Number(p.amount);
      // the state is checked again before anything leaves Selvara; a card refund goes to the provider last, with a key stable across retries
      const bad = financeBlock(kind, rec.data, amount); if (bad) throw new WsRefused(bad, 409);
      const provider = kind === "refund" ? await providerRefund(d, t, rec.data, amount, `refund-${a.id}`) : undefined;
      await applyFinance(t, rec, kind, amount, { by, reason: String(p.reason), ticket: String(p.ticket), approvalId: a.id, provider: provider?.id }, provider?.amount);
    });
  } else if (a.kind === "billing.pricing") {
    await within(d, q, decider, async (t) => {
      // add-on prices: those in the request, or (a request without them) the ones in force when it is applied
      const cur = await priceList(t); const addOns = (p.addOns as PriceList["addOns"] | undefined) ?? cur.data.addOns ?? {};
      const next: PriceList = { version: cur.data.version + 1, plans: p.plans as PriceList["plans"], addOns, at: t.now, by };
      if (cur.version === 0) await t.insert("billing-price", "current", null, next); else await t.update("billing-price", "current", next, cur.version);
      await t.audit("pricing.updated", `version ${next.version}: ${Object.entries(next.plans).map(([k, v]) => `${k} ${money(v.monthly, "USD")}/month, ${v.seats} seats`).join("; ")}${addOnText(addOns)}; reason: ${p.reason}; ticket ${p.ticket}; ${by}`);
    });
  } else if (a.kind === "rates.release" || a.kind === "rates.override") {
    await within(d, q, decider, async (t) => {
      const rec = await t.get<Rate>("billing-rate", String(p.code)); const cur = rec?.data ?? REFERENCE_RATES.find((x) => x.code === p.code); if (!cur) throw new WsRefused("Rate not found.", 409);
      const next: Rate = { ...cur };
      if (a.kind === "rates.release") {
        if (cur.status !== "Held" || !cur.candidate || cur.candidate.at !== Number(p.candidateAt)) throw new WsRefused("The held rate changed since this was requested. Reject this request.", 409);
        next.previous = cur.rate > 0 && cur.at > 0 ? { rate: cur.rate, until: t.now } : undefined; next.rate = cur.candidate.rate; next.status = "Applied"; next.source = "Feeds (released by a person)"; next.at = t.now; delete next.candidate;
      } else {
        if (cur.status === "Held") throw new WsRefused("The rate is now held; resolve it first. Reject this request.", 409);
        const v = p.values as { currency: string; rate: number; taxType: string; taxRate: number; taxEffective: string };
        next.previous = cur.rate > 0 && cur.at > 0 ? { rate: cur.rate, until: t.now } : undefined;
        Object.assign(next, { currency: v.currency, rate: v.rate, taxType: v.taxType, taxRate: v.taxRate, taxEffective: v.taxEffective, status: "Applied", source: "Override (approved)", at: t.now });
      }
      if (rec) await t.update("billing-rate", rec.id, next, rec.version); else await t.insert("billing-rate", next.code, null, next);
      await t.audit(a.kind === "rates.release" ? "rate.held.released" : "rate.override.applied", `${next.country} ${next.currency}: ${cur.rate} → ${next.rate}; ${next.taxType} ${next.taxRate} % from ${next.taxEffective}; reason: ${p.reason}; ticket ${p.ticket}; ${by}`);
    });
  } else if (a.kind === "mfa-reset-admin") {
    const uid = String(p.userId); const told = checked.told ?? []; // still someone platform staff may reset: checked before the decision (group8Check)
    // the record first (it fails before anything changes), then the effects, each safe to repeat if the decision is retried:
    // the person's authenticators go (Supabase), then their passkeys (GAP-076), their recovery codes and every session, in every company, and the notice
    // each company's own log names that company only: what else the person belongs to is not theirs to know
    const checks = keptConfirmation(p); const what = (company: string, log: "selvara" | "company" | "other" = "selvara") => `${p.person} (${company}); reason: ${p.reason}; ticket ${p.ticket}; ${checksText(checks, log)}; ${by}; effects: authenticators, passkeys and recovery codes removed, sessions ended, person told`;
    await within(d, q, decider, async (t) => {
      await t.audit("mfa.reset.approved", what(String(p.company)), "Authentication");
      for (const x of told) await t.companyAudit(x.tenantId, "mfa.reset.approved", what(x.company, x.tenantId === String(p.tenantId) ? "company" : "other"), "Authentication");
    });
    await d.auth.resetMfa(uid); await removePasskeysOnReset(d, uid, checked.keepPasskeys === true); await d.store.replaceRecovery(uid, []);
    for (const ss of await d.store.sessionsOf(uid)) if (!ss.revokedAt) await d.store.updateSession(ss.idHash, { revokedAt: d.now(), revokedWhy: "MFA reset by the platform" });
    await d.store.insertNotice({ id: `n${d.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, userId: uid, at: d.now(), text: "Selvara's support team reset your multi-factor authentication. Sign in again and enrol a new authenticator. If you did not ask for this, contact your company admin at once." });
    // the email goes once the decision has committed (its entry in the company's log: another connection), as a company's own reset (ws/flow.ts)
    return async () => {
      const text = `Selvara support reset the two-step verification of ${p.person}. Their sessions ended, and they set up a new authenticator at their next sign-in. If you did not expect this, contact Selvara support.`;
      for (const x of told) for (const userId of x.admins) await d.store.insertNotice({ id: `n${d.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`, userId, at: d.now(), text, tenantId: x.tenantId }).catch(() => undefined);
      const person = await d.store.profileById(uid); if (person) await sendMail(d, person.email, { t: "mfa-reset", by: "Selvara support", link: `${d.site.origin}/login` }, { tenantId: String(p.tenantId), actor: "Platform", ip: "platform" });
    };
  } else if (a.kind === RECOVERY_ADMIN) {
    const uid = String(p.userId); const told = checked.told ?? []; const ends = await recoveryEnds(d, uid, String(p.tenantId));
    // each company's own log names that company only; the link itself is in no log and on no screen
    const checks = keptConfirmation(p); const what = (company: string, log: "selvara" | "company" | "other" = "selvara") => `${p.person} (${company}); reason: ${p.reason}; ticket ${p.ticket}; ${checksText(checks, log)}; ${by}; effects: a single-use link to choose a new password goes to the person's own email address`;
    await within(d, q, decider, async (t) => {
      await t.audit("password.recovery.approved", what(String(p.company)), "Authentication");
      for (const x of told) await t.companyAudit(x.tenantId, "password.recovery.approved", what(x.company, x.tenantId === String(p.tenantId) ? "company" : "other"), "Authentication");
    });
    return async () => {
      if (!(await sendRecoveryLink(d, { userId: uid, tenantId: String(p.tenantId), requestId: a.id, platform: true, ends }, "Selvara support").catch(() => false))) return RECOVERY_NOT_SENT;
      const text = `Selvara support approved a password recovery of ${p.person}. They choose a new password with a link sent to their own address, then add an authenticator. If you did not expect this, contact Selvara support.`;
      for (const x of told) for (const userId of x.admins) await d.store.insertNotice({ id: `n${d.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`, userId, at: d.now(), text, tenantId: x.tenantId }).catch(() => undefined);
    };
  } else throw new WsRefused("This request cannot be applied here.", 409);
  return undefined;
}
/** A refund of what was paid through the provider goes back through it, up to what the provider received and has not refunded yet. Called
 *  only after the ledger rules passed, as the last step before the entry is written; the idempotency key is stable across retries, so a
 *  retried request never refunds twice. */
async function providerRefund(d: Deps, t: PTx, inv: Invoice, amount: number, idem: string): Promise<{ id: string; amount: number } | undefined> {
  const left = inv.providerPaid - (inv.providerRefunded ?? 0); if (left <= 0) return undefined;
  const pay = d.payments === undefined ? stripeFromEnv(process.env, d.net) : d.payments;
  if (!pay) throw new WsRefused("This invoice was paid through the payment provider, which is not configured any more. Refund it there.", 409);
  const pi = (await t.list<Entry>("billing-entry", inv.tenantId)).map((x) => x.data).find((x) => x.invoiceId === inv.id && x.type === "payment" && x.provider?.startsWith("stripe:"))?.provider?.slice(7);
  if (!pi) return undefined;
  const take = Math.min(amount, left);
  return { id: `stripe:${await pay.refund(pi, take, idem)}`, amount: take };
}

export function admin8Routes(h: Admin8Helpers): Record<string, H> {
  /** Platform staff. Batch 3a: what ran out is recorded first (expiry.ts: the person's own elevation, GAP-086; platform requests, GAP-081). */
  const staff = (fn: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => h.signed(async (d, r, c) => {
    if (!c.a.platform) return err(403, "Not permitted.");
    await recordRanOut(d, c.p, c.a.role); await sweepPlatform(d, c.p.id);
    return answer(() => fn(d, r, c));
  });
  const elevated = (fn: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => staff(async (d, r, c) => {
    if (c.a.role !== "super") return err(403, "Not permitted.");
    return (await d.plat.elevation(c.p.id, d.now(), elevationSession(c.s.idHash))) ? fn(d, r, c) : err(403, ELEVATE);
  });
  const second = async (d: Deps, c: Ctx) => ((await d.plat.superAdmins(c.p.id)).filter((x) => x !== c.p.id).length < 1 ? "No other platform super admin can approve this. Add a second one first." : null);
  /** A request another elevated super admin approves (one open request per kind and subject). */
  const request = async (d: Deps, r: Req, c: Ctx, kind: string, subject: string, title: string, payload: Record<string, unknown>, forbid: string[] = []) => {
    const none = await second(d, c); if (none) return err(409, none);
    if (await d.plat.pendingApproval(c.p.id, kind, subject, d.now())) return err(409, "A request for this item is already waiting for approval.");
    const id = await requestDecision(d, c.p, { kind, title, subject, payload, ttlMs: 24 * HOUR, forbid }, d.now(), h.entry(d, r, c.p, c.a, `approval.${kind}.requested`, requestedText(title, payload)));
    return { status: 202, body: { pending: true, id } } as Res;
  };
  /** A platform store unit of work that may need a second super admin decides inside and returns `ask`; the request (the platform's own
   *  approvals, another pool connection) is made once it has committed (connGuard.ts). The answers are those `request` gives. */
  type Ask = { ask: { kind: string; subject: string; title: string; payload: Record<string, unknown> } };
  const asking = (kind: string, subject: string, title: string, payload: Record<string, unknown>): Ask => ({ ask: { kind, subject, title, payload } });
  const settle = (d: Deps, r: Req, c: Ctx, out: Res | Ask): Promise<Res> | Res => ("ask" in out ? request(d, r, c, out.ask.kind, out.ask.subject, out.ask.title, out.ask.payload) : out);
  const pay = (d: Deps) => (d.payments === undefined ? stripeFromEnv(process.env, d.net) : d.payments);
  /** Each company's status as the platform lists it (billing stops for any that is not Active: server/billing.ts billingStop). */
  const companyStatuses = async (d: Deps, c: Ctx) => new Map((await d.plat.companies(c.p.id, d.now())).map((x) => [x.id, x.status as string]));
  const mailInvoice = (d: Deps, r: Req, c: Ctx, to: string, inv: Invoice, resent: boolean) =>
    sendMail(d, to, { t: "invoice", id: inv.id, amount: money(outstanding(inv) || inv.total, inv.currency), due: new Date(inv.dueAt).toISOString().slice(0, 10), link: `${d.site.origin}/ws/billingws`, resent }, { tenantId: inv.tenantId, actor: c.p.person, ip: r.ip });

  /* ---------- billing ---------- */
  const billingData = staff(async (d, _r, c) => {
    const companies = await d.plat.companies(c.p.id, d.now()); // the platform's companies, read before the unit of work (connGuard.ts)
    return ok(await pstoreOf(d).tx(actorOf(c, _r), d.now(), async (t) => {
      const now = d.now(); const accounts = await t.list<Account>("billing-account"); const invoices = (await t.list<Invoice>("billing-invoice")).map((x) => x.data);
      const p = pay(d);
      const answered = new Set((await t.list("billing-plan-answer")).map((x) => x.id));
      const requests = (await t.list<{ plan: string; by?: string; at: number; status?: string; company?: string }>("billing-plan-request")).map((x) => ({ id: x.id, tenantId: x.tenantId, ...x.data }));
      return {
        accounts: accounts.map((x) => { const mine = invoices.filter((i) => i.tenantId === x.id); return { ...x.data, balance: mine.reduce((n, i) => n + outstanding(i), 0), pastDue: mine.filter((i) => shown(i, now) === "Past due").length, lastInvoice: mine.at(-1)?.id ?? null }; }),
        invoices: invoices.map((i) => invoiceView(i, now)).reverse(), entries: (await t.list<Entry>("billing-entry")).map((x) => x.data).reverse().slice(0, 300),
        companies: companies.map((x) => ({ id: x.id, ref: x.ref, name: x.name, status: x.status, hasAccount: accounts.some((a) => a.id === x.id) })),
        prices: (await priceList(t)).data, methods: METHODS.filter((m) => m !== "Card (Stripe)" || !!p), payments: p ? { mode: p.mode } : null, planRequests: requests.filter((x) => !answered.has(x.id)).reverse(),
        thresholdUsd: FINANCE_DUAL_USD_CENTS / 100, mail: mailConfigured(d),
      };
    }, { read: true }));
  });
  /** Whether the account's billing contact was a member of the company and left: that answer only, about an address staff already see here. */
  const contactState = staff(async (d, r, c) => {
    const id = s(r.path[3], 40); const acc = await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => t.get<Account>("billing-account", id), { read: true });
    return acc ? ok({ left: !!(await contactLeft(d, { tenantId: id, id: "" }, acc.data)) }) : err(404, "Billing account not found.");
  });
  /** Sets up (or changes) a company's billing account: plan, cycle, currency, country (tax), contact, address, method. Changes apply from the next invoice. */
  const accountSave = elevated(async (d, r, c) => {
    const m = meta(r); if (m.bad) return err(400, m.bad);
    const tenantId = s(r.body.tenantId, 40); const co = (await d.plat.companies(c.p.id, d.now())).find((x) => x.id === tenantId); if (!co) return err(404, "Company not found.");
    const plan = s(r.body.plan, 40); const cycle = s(r.body.cycle, 20); const currency = s(r.body.currency, 3).toUpperCase(); const country = s(r.body.country, 2).toUpperCase(); const method = s(r.body.method, 40);
    const contact = { name: s(r.body.contactName, 80), email: s(r.body.contactEmail, 254).toLowerCase() }; const address = s(r.body.address, 300);
    await settleRequirement(d, tenantId, r.ip); // a plan without single sign-on, not recorded yet, is recorded before another one is saved
    const saved: Res = await pstoreOf(d).tx(actorOf(c, r), d.now(), async (t) => {
      const prices = (await priceList(t)).data;
      if (!prices.plans[plan]) return err(400, "Choose a plan from the price list.");
      if (!CYCLES[cycle]) return err(400, "Choose Monthly, Quarterly or Annual.");
      if (!(await ratesOf(t)).all.some((x) => x.code === country)) return err(400, "Choose a country from the rates and tax list.");
      if (!(await ratesOf(t)).all.some((x) => x.currency === currency)) return err(400, "Choose a currency from the rates list.");
      if (!twoDecimals(currency)) return err(400, "Billing supports currencies with two decimals only.");
      if (!METHODS.includes(method) || (method === "Card (Stripe)" && !pay(d))) return err(400, "Choose a billing method that is configured.");
      if (!contact.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) return err(400, "Enter the billing contact's name and email.");
      const rec = await t.get<Account>("billing-account", tenantId); const today = new Date(t.now).toISOString().slice(0, 10);
      const trialDays = Math.max(0, Math.min(90, Number(r.body.trialDays) || 0));
      const moved = !!rec && !(contact.name === rec.data.contact.name && sameMailbox(contact.email, rec.data.contact.email));
      const next: Account = rec ? { ...rec.data, plan, cycle, currency, country, contact, address, method, contactAt: moved ? t.now : contactSince(rec, t.now) }
        : { tenantId, ref: co.ref, company: co.name, plan, cycle, currency, country, contact, address, method, status: trialDays ? "Trial" : "Active", trialEnds: trialDays ? new Date(t.now + trialDays * DAY).toISOString().slice(0, 10) : undefined, nextPeriod: trialDays ? new Date(t.now + trialDays * DAY).toISOString().slice(0, 10) : today, createdBy: c.p.person, at: t.now, contactAt: t.now };
      if (rec) await t.update("billing-account", tenantId, next, rec.version); else await t.insert("billing-account", tenantId, tenantId, next);
      await t.audit(rec ? "billing.account.updated" : "billing.account.created", `${co.ref}: ${plan}, ${cycle}, ${currency}, tax country ${country}, ${method}${moved ? ", billing contact changed" : ""}${trialDays && !rec ? `, trial ${trialDays} days` : ""}; reason: ${m.reason}; ticket ${m.ticket}`, "Billing", tenantId);
      return ok(next);
    });
    if (saved.status === 200) await settleRequirement(d, tenantId, r.ip); // the plan may include single sign-on now, or no longer
    return saved;
  });
  const pricing = elevated(async (d, r, c) => {
    const m = meta(r); if (m.bad) return err(400, m.bad);
    const raw = (r.body.plans ?? {}) as Record<string, { monthly?: unknown; seats?: unknown }>; const plans: PriceList["plans"] = {};
    for (const [k, v] of Object.entries(raw).slice(0, 10)) {
      const name = s(k, 40); const monthly = Math.round(Number(v?.monthly) * 100); const seats = Math.round(Number(v?.seats));
      if (!/^[A-Za-z][A-Za-z0-9 ]{1,39}$/.test(name) || !(monthly >= 0 && monthly <= 1e8) || !(seats >= 1 && seats <= 100000)) return err(400, "Each plan needs a name, a monthly price (0 to 1,000,000) and seats (1 or more).");
      plans[name] = { monthly, seats };
    }
    if (!Object.keys(plans).length) return err(400, "Give at least one plan.");
    // add-on prices (lib/vendorQuestions.ts ADDONS): only known add-ons; left out, the ones in force are kept when the change is applied
    let addOns: PriceList["addOns"] | undefined;
    if (r.body.addOns !== undefined) {
      if (!r.body.addOns || typeof r.body.addOns !== "object" || Array.isArray(r.body.addOns)) return err(400, "Give the add-on prices as a list by add-on.");
      addOns = {};
      for (const [k, v] of Object.entries(r.body.addOns as Record<string, { monthly?: unknown }>).slice(0, 10)) {
        const monthly = Math.round(Number(v?.monthly) * 100);
        if (!isAddOn(k)) return err(400, "Unknown add-on.");
        if (!(monthly >= 0 && monthly <= 1e8)) return err(400, "Each add-on needs a monthly price (0 to 1,000,000).");
        addOns[k] = { monthly };
      }
    }
    return request(d, r, c, "billing.pricing", "price-list", `Change the price list: ${Object.entries(plans).map(([k, v]) => `${k} ${money(v.monthly, "USD")}/month`).join(", ")}${addOns ? addOnText(addOns) : ""}`, { plans, ...(addOns ? { addOns } : {}), reason: m.reason, ticket: m.ticket });
  });
  /** Issues every invoice due up to a day (each account's next period), locking today's rates and tax. */
  const issue = elevated(async (d, r, c) => {
    const upTo = s(r.body.upTo, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(upTo) || Number.isNaN(Date.parse(upTo))) return err(400, "Choose the last day to invoice up to.");
    if (Date.parse(`${upTo}T00:00:00Z`) > d.now() + 31 * DAY) return err(400, "Invoices can be issued at most a month ahead.");
    // a suspended, closing or closed company gets no new invoice (issueFor refuses it; a company the platform does not list as Active is
    // refused too); each refusal is in the platform's log
    const statusOf = await companyStatuses(d, c);
    // as when staff change the plan: one without single sign-on, not recorded yet, is recorded before the asked-for one comes into force
    for (const a of await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => t.list<Account>("billing-account"), { read: true })) if (a.data.pendingPlan) await settleRequirement(d, a.data.tenantId, r.ip);
    const res = await pstoreOf(d).tx(actorOf(c, r), d.now(), async (t) => {
      const issued: string[] = []; const skipped: string[] = []; const planned = new Set<string>(); const mails: { to: string; inv: Invoice }[] = [];
      for (const acc of await t.list<Account>("billing-account")) {
        if (acc.data.pendingPlan) planned.add(acc.data.tenantId);
        for (let n = 0; n < 12; n++) { const out = await issueFor(t, acc as never, upTo, c.p.person, statusOf.get(acc.data.tenantId) ?? null);
          if (out.stopped) { skipped.push(`${acc.data.ref}: ${out.skipped}`); await t.audit("invoice.refused", `${acc.data.ref}: no invoice issued up to ${upTo}, ${out.skipped}; requested by ${c.p.person}`); break; }
          if (out.invoice) { issued.push(out.invoice.id); mails.push({ to: acc.data.contact.email, inv: out.invoice }); const fresh = await t.get<Account>("billing-account", acc.id); if (fresh) Object.assign(acc, fresh); } else { if (n === 0 && out.skipped !== "not due yet") skipped.push(`${acc.data.ref}: ${out.skipped}`); break; } }
      }
      await t.audit("invoices.issued", `${issued.length} invoices up to ${upTo}${skipped.length ? `; skipped: ${skipped.join("; ")}` : ""}`);
      return { issued, skipped, mails, planned };
    });
    for (const id of res.planned) await settleRequirement(d, id, r.ip); // another plan came into force with its invoice
    // after the invoices are saved: each billing contact is emailed when email is set up (a failure never undoes an invoice)
    let emailed = 0; for (const m of res.mails) if ((await mailInvoice(d, r, c, m.to, m.inv, false)).sent) emailed++;
    return ok({ issued: res.issued, skipped: res.skipped, emailed, mail: mailConfigured(d) });
  });
  /** Emails an invoice to the account's billing contact again. */
  const sendInvoice = elevated(async (d, r, c) => {
    if (!mailConfigured(d)) return err(409, "Email is not set up for the platform yet. Download the invoice and send it yourself.");
    const found = await pstoreOf(d).tx(actorOf(c, r), d.now(), async (t) => {
      const inv = (await t.get<Invoice>("billing-invoice", s(r.path[3], 40)))?.data; if (!inv) return null;
      return { inv, to: (await t.get<Account>("billing-account", inv.tenantId))?.data.contact.email ?? "" };
    }, { read: true });
    if (!found) return err(404, "Invoice not found.");
    const m = await mailInvoice(d, r, c, found.to, found.inv, true);
    return m.sent ? ok({ sent: true }) : err(m.reason === "rate limited" ? 429 : 502, m.reason === "rate limited" ? "Too many messages to this address in the last hour. Try later." : "The email could not be sent. Try again later.");
  });
  /** credit | refund | markpaid | writeoff | void: a credit, refund or "paid" mark below the threshold at once; above it, every write-off and
   *  every void (owner decision 2026-12-06) a second elevated super admin approves. */
  const finance = elevated(async (d, r, c) => {
    const kind = r.path[4] as FinanceKind; if (!["credit", "refund", "markpaid", "writeoff", "void"].includes(kind)) return err(404, "Not found.");
    const m = meta(r); if (m.bad) return err(400, m.bad);
    return settle(d, r, c, await pstoreOf(d).tx(actorOf(c, r), d.now(), async (t): Promise<Res | Ask> => {
      const rec = await t.get<Invoice>("billing-invoice", s(r.path[3], 40)); if (!rec) return err(404, "Invoice not found.");
      const inv = rec.data; const amount = kind === "markpaid" || kind === "writeoff" ? outstanding(inv) : kind === "void" ? 0 : minor(r.body.amount);
      const bad = financeBlock(kind, inv, amount); if (bad) return err(409, bad);
      // the threshold counts what one person already applied alone on this invoice, so an amount cannot be split to avoid a second approver
      const alone = (await t.list<Entry>("billing-entry", inv.tenantId)).map((x) => x.data).filter((e) => e.invoiceId === inv.id && !e.approvalId && e.by !== "Payment provider" && ["credit", "refund", "markpaid", "void"].includes(e.type)).reduce((n, e) => n + e.amount, 0);
      const sum = kind === "void" ? inv.total : amount; const usd = usdCents(sum + alone, inv.rate.perUsd);
      const dual = kind === "writeoff" || kind === "void" || usd === null || usd > FINANCE_DUAL_USD_CENTS || (inv.currency !== "USD" && !(await appliedRate(t, inv.currency)));
      if (dual) {
        const asked = inv.currency === "USD" ? null : usdCents(sum, inv.rate.perUsd); // the title names the amount asked for; the threshold counts both
        const title = `${FINANCE_TITLE[kind]} ${money(sum, inv.currency)} on ${inv.id} (${inv.ref})${asked !== null ? `, about ${money(asked, "USD")}` : ""}${alone > 0 ? `, with ${money(alone, inv.currency)} already applied without a second person` : ""}`;
        return asking(`billing.${kind}`, inv.id, title, { invoiceId: inv.id, amount, reason: m.reason, ticket: m.ticket }); // asked once this commits
      }
      const provider = kind === "refund" ? await providerRefund(d, t, inv, amount, `refund-${inv.id}-${inv.refunded}-${amount}`) : undefined;
      const out = await applyFinance(t, rec, kind, amount, { by: `${c.p.person} (single elevated super admin, below USD ${FINANCE_DUAL_USD_CENTS / 100})`, reason: m.reason, ticket: m.ticket, provider: provider?.id }, provider?.amount);
      return ok(invoiceView(out, t.now));
    }));
  });
  /** A payment link (provider's hosted checkout) for what is still due, to send to the billing contact. */
  const payLink = elevated(async (d, r, c) => {
    const p = pay(d); if (!p) return err(409, "No payment provider is configured. Invoices are paid by bank transfer.");
    const statusOf = await companyStatuses(d, c);
    return pstoreOf(d).tx(actorOf(c, r), d.now(), async (t) => {
      const rec = await t.get<Invoice>("billing-invoice", s(r.path[3], 40)); if (!rec) return err(404, "Invoice not found.");
      const due = outstanding(rec.data); if (!due) return err(400, "Nothing is due on this invoice.");
      // no new charge for a suspended, closing or closed company (the invoice itself stays); the refusal is in the platform's log
      const stop = await billingStop(t, rec.data.tenantId, statusOf.get(rec.data.tenantId) ?? null);
      if (stop) { await t.audit("invoice.payment_link.refused", `${rec.id} ${rec.data.ref}: ${stop}; requested by ${c.p.person}`); return err(409, BILLING_STOPPED); }
      await expireEarlier(p, rec.data, (await t.list<{ invoiceId: string; session: string }>("billing-checkout", rec.data.tenantId)).map((x) => x.data));
      const ses = await p.checkout(rec.data, due, d.site.origin, `checkout-${rec.id}-${due}-${Math.floor(t.now / HOUR)}`);
      rec.data.checkout = { id: ses.id, url: ses.url, at: t.now }; await t.update("billing-invoice", rec.id, rec.data, rec.version);
      await t.audit("invoice.payment_link.created", `${rec.id} ${rec.data.ref}: ${money(due, rec.data.currency)} (${p.mode})`, "Billing", rec.data.tenantId);
      return ok({ url: ses.url });
    });
  });
  /** Turns a paid add-on on or off for one company (owner decision 2026-12-06, DECISIONS evening item 10): one elevated super admin, with a
   *  reason and a ticket, in the platform's log and the company's own. On needs the company's billing account, an Active company and a
   *  price for the add-on on the price list in force (no price, no add-on: deny by default); it is billed from the next invoice. Off stops
   *  it from the next invoice; what the add-on made stays (custom vendor questions are kept and stop being added to new questionnaires). */
  const addOnSwitch = elevated(async (d, r, c) => {
    const action = r.path[5]; if (action !== "on" && action !== "off") return err(404, "Not found.");
    const addOn = s(r.body.addOn, 40); if (!isAddOn(addOn)) return err(400, "Choose an add-on.");
    const m = meta(r); if (m.bad) return err(400, m.bad);
    const tenantId = s(r.path[3], 40); const statusOf = await companyStatuses(d, c);
    return pstoreOf(d).tx(actorOf(c, r), d.now(), async (t) => {
      const rec = await t.get<Account>("billing-account", tenantId); if (!rec) return err(404, "This company has no billing account yet. Set it up first.");
      const a = rec.data; const on = addOnOn(a, addOn);
      if (action === "on" && on) return err(409, `${addOnName(addOn)} is already on for ${a.ref}.`);
      if (action === "off" && !on) return err(409, `${addOnName(addOn)} is not on for ${a.ref}.`);
      let price = "";
      if (action === "on") {
        if (statusOf.get(tenantId) !== "Active") return err(409, "Add-ons can be turned on only for an active company.");
        const p = (await priceList(t)).data.addOns?.[addOn];
        if (!p || !Number.isFinite(p.monthly) || p.monthly < 0) return err(409, `${addOnName(addOn)} has no price on the price list. Set its price first (a second elevated super admin approves it).`);
        price = `, ${money(p.monthly, "USD")}/month from the next invoice`;
      }
      const list = (Array.isArray(a.addOns) ? a.addOns : []).filter((x) => x !== addOn);
      const next: Account = { ...a, contactAt: contactSince(rec, t.now), addOns: action === "on" ? [...list, addOn] : list };
      await t.update("billing-account", rec.id, next, rec.version);
      await t.audit(action === "on" ? "billing.addon.enabled" : "billing.addon.disabled", `${a.ref}: ${addOnName(addOn)} turned ${action}${price}; reason: ${m.reason}; ticket ${m.ticket}`, "Billing", tenantId);
      return ok(next);
    });
  });
  /** A company admin asked for another plan from the next period: accepted (it applies at the next invoice) or declined. */
  const planDecide = elevated(async (d, r, c) => {
    const accept = r.path[4] === "accept"; const why = s(r.body.reason); if (why.length < 10) return err(400, "Give a reason of at least 10 characters.");
    let told: Parameters<typeof tellPlanAnswer>[1] | null = null; // the company is told once it is kept
    const out = await pstoreOf(d).tx(actorOf(c, r), d.now(), async (t) => {
      const rq = await t.get<{ plan: string; at: number; status?: string; byName?: string }>("billing-plan-request", s(r.path[3], 60)); if (!rq) return err(404, "Request not found.");
      if (await t.get("billing-plan-answer", rq.id)) return err(409, "This request has already been decided.");
      const acc = rq.tenantId ? await t.get<Account>("billing-account", rq.tenantId) : null; if (!acc) return err(409, "This company has no billing account yet.");
      const keep = rq.data.plan === acc.data.plan; const coming = acc.data.pendingPlan?.plan ?? null; // keeping the plan in force cancels the change that is pending
      if (accept) { if (!(await priceList(t)).data.plans[rq.data.plan]) return err(400, "That plan is no longer on the price list."); if (keep) delete acc.data.pendingPlan; else acc.data.pendingPlan = { plan: rq.data.plan, requestedBy: rq.data.byName ?? "company admin", at: rq.data.at, source: rq.id }; acc.data.contactAt = contactSince(acc, t.now); await t.update("billing-account", acc.id, acc.data, acc.version); }
      // the request row is the company's; the platform's answer is kept beside it
      await t.insert("billing-plan-answer", rq.id, rq.tenantId, { accepted: accept, by: c.p.person, at: t.now, reason: why });
      await t.audit(accept ? "billing.plan_change.accepted" : "billing.plan_change.declined", `${acc.data.ref}: ${keep ? `keeps ${rq.data.plan}${coming ? `, the change to ${coming} ${accept ? "is cancelled" : "stays"}` : ""}` : `${rq.data.plan} from the next period`}; ${why}`, "Billing", rq.tenantId);
      told = { id: rq.id, tenantId: rq.tenantId!, plan: rq.data.plan, accepted: accept, reason: why, from: acc.data.nextPeriod, keep, coming };
      return ok({ accepted: accept });
    });
    if (told) await tellPlanAnswer(d, told, r.ip);
    return out;
  });

  /* ---------- rates and tax ---------- */
  const ratesData = staff(async (d, r, c) => ok(await pstoreOf(d).tx(actorOf(c, r), d.now(), async (t) => {
    const { all } = await ratesOf(t); const last = (await t.get<{ at: number; by: string; errors: string[] }>("billing-rate-refresh", "last"))?.data ?? null;
    return { rates: all, lastRefresh: last, rules: { moveMax: 3, disagreeMax: 1, staleHours: 48 } };
  }, { read: true })));
  const refresh = elevated(async (d, r, c) => {
    const feeds = await readFeeds(d.net); // outside any transaction
    if (!feeds.ecb && !feeds.er) return err(502, feeds.errors.join(" "));
    return pstoreOf(d).tx(actorOf(c, r), d.now(), async (t) => {
      const { all } = await ratesOf(t); let applied = 0; let held = 0;
      for (const cur of all.filter((x) => x.currency !== "USD")) {
        const rec = await t.get<Rate>("billing-rate", cur.code); const v = judge(cur, feeds, t.now); const next: Rate = { ...cur };
        if (v.apply) { if (cur.status === "Applied" && cur.rate > 0 && cur.at > 0) next.previous = { rate: cur.rate, until: t.now }; Object.assign(next, { rate: v.apply, status: "Applied", source: v.source ?? "Feeds", at: t.now }); delete next.candidate; applied++; }
        else { next.status = "Held"; next.candidate = v.candidate; held++; }
        if (rec) await t.update("billing-rate", rec.id, next, rec.version); else await t.insert("billing-rate", cur.code, null, next);
      }
      const lr = await t.get("billing-rate-refresh", "last"); const info = { at: t.now, by: c.p.person, errors: feeds.errors };
      if (lr) await t.update("billing-rate-refresh", "last", info, lr.version); else await t.insert("billing-rate-refresh", "last", null, info);
      await t.audit("rates.refreshed", `${applied} applied, ${held} held for a person${feeds.errors.length ? `; ${feeds.errors.join(" ")}` : ""}`);
      return ok({ applied, held, errors: feeds.errors });
    });
  });
  const rateAction = elevated(async (d, r, c) => {
    const code = s(r.path[2], 2).toUpperCase(); const action = r.path[3]; const m = meta(r); if (m.bad) return err(400, m.bad);
    return settle(d, r, c, await pstoreOf(d).tx(actorOf(c, r), d.now(), async (t): Promise<Res | Ask> => {
      const rec = await t.get<Rate>("billing-rate", code); const cur = rec?.data ?? REFERENCE_RATES.find((x) => x.code === code); if (!cur) return err(404, "Rate not found.");
      if (action === "release") {
        if (cur.status !== "Held" || !cur.candidate) return err(400, "This rate is not held.");
        return asking("rates.release", code, `Release the held ${cur.currency} rate for ${cur.country}: ${cur.rate || "none"} → ${cur.candidate.rate} (${cur.candidate.reason})`, { code, candidateAt: cur.candidate.at, reason: m.reason, ticket: m.ticket });
      }
      if (action === "reject") { // safe direction: the rate in force stays
        if (cur.status !== "Held" || !rec) return err(400, "This rate is not held.");
        const next: Rate = { ...cur, status: cur.at > 0 ? "Applied" : "Reference" }; const was = cur.candidate; delete next.candidate;
        await t.update("billing-rate", rec.id, next, rec.version);
        await t.audit("rate.held.rejected", `${cur.country} ${cur.currency}: kept ${cur.rate || "no rate"}, discarded ${was?.rate} (${was?.reason}); reason: ${m.reason}; ticket ${m.ticket}`);
        return ok(next);
      }
      if (action === "override") {
        if (cur.status === "Held") return err(400, "Resolve the held rate first.");
        const currency = s(r.body.currency, 3).toUpperCase(); const rate = Number(r.body.rate); const taxRate = Number(r.body.taxRate); const taxType = s(r.body.taxType, 20); const taxEffective = s(r.body.taxEffective, 10);
        if (!/^[A-Z]{3}$/.test(currency)) return err(400, "Enter a 3-letter currency code, for example USD.");
        if (!twoDecimals(currency)) return err(400, "Billing supports currencies with two decimals only.");
        if (!(rate > 0 && rate <= 10_000_000)) return err(400, "Enter a rate per 1 USD above 0.");
        if (!(taxRate >= 0 && taxRate <= 100)) return err(400, "Enter a tax rate from 0 to 100.");
        if (!["VAT", "GST", "GST/HST", "Sales tax", "WHT", "None"].includes(taxType)) return err(400, "Choose a tax type from the list.");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(taxEffective)) return err(400, "Choose the date the tax rate applies from.");
        return asking("rates.override", code, `Override ${cur.country}: ${currency} ${rate} per USD; ${taxType} ${taxRate} % from ${taxEffective}`, { code, values: { currency, rate, taxType, taxRate, taxEffective }, reason: m.reason, ticket: m.ticket });
      }
      return err(404, "Not found.");
    }));
  });

  /* ---------- admin-level MFA resets ---------- */
  const mfaData = staff(async (d, _r, c) => {
    const admins = await d.plat.mfaResetPeople(c.p.id);
    // everyone who can be reset is listed; whether they have an authenticator is asked for the first MFA_LOOKUPS people only
    const people = [...new Set(admins.map((a) => a.userId))].slice(0, MFA_LOOKUPS);
    const enrolled = new Map(await Promise.all(people.map(async (id) => [id, await d.auth.mfaEnrolled(id).catch(() => false)] as const)));
    const supers = await Promise.all((await d.plat.superAdmins(c.p.id)).map(async (id) => ({ id, name: (await d.store.profileById(id))?.person ?? "" })));
    const reqs = (await d.plat.approvals(c.p.id)).filter((a) => a.kind === "mfa-reset-admin" || a.kind === RECOVERY_ADMIN);
    const links = new Map<string, number>(); // when an approved recovery's unused link ends: until then its requester may withdraw it
    for (const x of reqs) if (x.kind === RECOVERY_ADMIN && x.status === "Approved" && x.createdAt > d.now() - 24 * HOUR - RECOVERY.LINK_MS) { const l = await recoveryLinkOf(d, String(x.payload.userId), x.id); if (l) links.set(x.id, l.expires); }
    return ok({
      admins: admins.map((a) => ({ ...a, sponsor: hasSponsor(admins, a.tenantId, a.userId), mfa: enrolled.has(a.userId) ? (enrolled.get(a.userId) ? "Enrolled" : "Not enrolled") : "Not checked", pending: reqs.some((x) => x.status === "Pending" && x.expiresAt > d.now() && x.subject === a.userId) })),
      supers: supers.filter((x) => x.id !== c.p.id), checks: MFA_CHECKS, reasons: MFA_REASONS, recoveryReasons: RECOVERY_REASONS,
      requests: reqs.map((x) => ({ id: x.id, recovery: x.kind === RECOVERY_ADMIN, ...(links.has(x.id) ? { linkUntil: links.get(x.id) } : {}), status: x.status === "Pending" && x.expiresAt <= d.now() ? "Expired" : x.status, title: x.title, requestedBy: x.requestedByName, mine: x.requestedBy === c.p.id, named: x.payload.namedName, namedId: x.payload.named, ticket: x.payload.ticket, reason: x.payload.reason, person: x.payload.person, company: x.payload.company, at: x.createdAt, expiresAt: x.expiresAt, decided: x.decidedReason ?? null })),
    });
  });
  /** Whether the billing contact on record can confirm the request for a company's only admin, or why not (lib/soleAdmin.ts). */
  const mfaContact = staff(async (d, r, c) => {
    const tenantId = s(r.path[3], 40); const userId = s(r.path[4], 40); const who = (await d.plat.mfaResetPeople(c.p.id)).find((x) => x.userId === userId && x.tenantId === tenantId); if (!who) return err(404, "Person not found.");
    const b = await billingOnRecord(d, actorOf(c, r), tenantId); return ok({ billing: b ? { name: b.name } : null, why: billingBlock(b, { name: who.person, email: who.email }, d.now()) });
  });
  /** Support (no elevation needed: it only asks) or an elevated super admin asks; the named super admin decides. `recovery`: for someone who
   *  forgot their password before adding an authenticator (passwordRecovery.ts); the same checks, another change when it is approved. */
  const mfaRequest = staff(async (d, r, c) => {
    if (c.a.role === "super" && !(await d.plat.elevation(c.p.id, d.now(), elevationSession(c.s.idHash)))) return err(403, ELEVATE);
    const checks = Array.isArray(r.body.checks) ? r.body.checks.map(String) : [];
    const confirmation = r.body.confirmation && typeof r.body.confirmation === "object" ? (r.body.confirmation as Record<string, unknown>) : null;
    if (!(confirmation ? CONTACT_CHECKS : MFA_CHECKS).every((x) => checks.includes(x))) return err(400, "Confirm all three identity checks before submitting.");
    const recovery = r.body.recovery === true;
    const reason = s(r.body.reason, 80); if (!(recovery ? [...RECOVERY_REASONS] as string[] : MFA_REASONS).includes(reason)) return err(400, "Choose a reason from the list.");
    const details = s(r.body.details); if (details.length < 10) return err(400, "Describe what you verified (at least 10 characters).");
    const ticket = s(r.body.ticket, 20).toUpperCase(); if (!TICKET.test(ticket)) return err(400, "Enter a ticket reference like SEC-1234.");
    const userId = s(r.body.userId, 40); const tenantId = s(r.body.tenantId, 40); const named = s(r.body.named, 40);
    const people = await d.plat.mfaResetPeople(c.p.id); const who = people.find((x) => x.userId === userId && x.tenantId === tenantId); if (!who) return err(404, "Person not found: platform staff reset company admins and owners, and members of more than one company.");
    if (recovery && userId === c.p.id) return err(403, "You cannot ask to restore your own sign-in.");
    if (userId === c.p.id) return err(403, "You cannot reset your own MFA.");
    const no = recovery ? recoveryMailBlock(d) ?? (await recoveryRefusal(d, userId, tenantId, true, r.ip)) : null; if (no) return err(409, no);
    const supers = await d.plat.superAdmins(c.p.id);
    if (!supers.includes(named) || named === c.p.id || named === userId) return err(400, "Choose a named approver from the eligible people.");
    if (await d.plat.pendingApproval(c.p.id, "mfa-reset-admin", userId, d.now())) return err(409, "A reset is already pending for this person.");
    if (recovery && (await d.plat.pendingApproval(c.p.id, RECOVERY_ADMIN, userId, d.now()))) return err(409, "A password recovery is already pending for this person.");
    const namedName = (await d.store.profileById(named))?.person ?? "";
    // another active Company Admin confirms it; with none, a contact on record (lib/soleAdmin.ts)
    const sponsor = hasSponsor(people, tenantId, userId); if (sponsor === !!confirmation) return err(409, sponsor ? HAS_SPONSOR : NEEDS_CONTACT);
    if (confirmation && holdsPhone(details)) return err(400, NO_PHONE);
    const given = confirmation && confirmationOf({ kind: s(confirmation.kind, 20), name: s(confirmation.name, 80), reference: s(confirmation.reference, 120), recordDate: s(confirmation.recordDate, 10), calledOnRecord: confirmation.calledOnRecord === true, notThePerson: confirmation.notThePerson === true } as ConfirmationInput,
      { person: { name: who.person, email: who.email }, staff: [c.p.person, namedName], ended: await endedNames(d, tenantId), billing: confirmation.kind === "billing" ? await billingOnRecord(d, actorOf(c, r), tenantId) : null, now: d.now() });
    if (given && "error" in given) return err(400, given.error); const kept = given as Confirmation | null;
    const asked = kept ? { checks: CONTACT_CHECKS, confirmation: kept } : { checks: MFA_CHECKS, ...BY_COMPANY_ADMIN };
    // nobody else in the company would be told: the person is, at their own address (a mail that does not go does not stop the request)
    const tell = () => (kept ? sendMail(d, who.email, { t: "reset-asked", recovery, company: who.company, link: `${d.site.origin}/login` }, { tenantId, actor: "Platform", ip: "platform" }).catch(() => undefined) : undefined);
    if (recovery) {
      const title = `Password recovery for ${who.person} (${who.role}, ${who.company})`;
      const id = await requestDecision(d, c.p, { kind: RECOVERY_ADMIN, title, subject: userId, ttlMs: 24 * HOUR, forbid: [userId],
        payload: { userId, tenantId, person: who.person, company: who.company, reason, details, ticket, named, namedName, ...asked } },
        d.now(), h.entry(d, r, c.p, c.a, `approval.${RECOVERY_ADMIN}.requested`, `${title}; reason: ${reason}; ticket ${ticket}; named approver ${namedName}; ${checksText(kept)}`));
      await endRecoveryLink(d, userId); // a newer request ends an earlier link
      await tell();
      return { status: 202, body: { pending: true, id } };
    }
    const title = `Reset MFA of ${who.person} (${who.role}, ${who.company})`;
    const id = await requestDecision(d, c.p, { kind: "mfa-reset-admin", title, subject: userId, ttlMs: 24 * HOUR, forbid: [userId],
      payload: { userId, tenantId, person: who.person, company: who.company, reason, details, ticket, named, namedName, ...asked } },
      d.now(), h.entry(d, r, c.p, c.a, "approval.mfa-reset-admin.requested", `${title}; reason: ${reason}; ticket ${ticket}; named approver ${namedName}; ${checksText(kept)}`));
    await tell();
    return { status: 202, body: { pending: true, id } };
  });
  /** The requester withdraws (safe direction: support may, without elevation); an approved password recovery too, while its link is unused. */
  const mfaWithdraw = staff(async (d, r, c) => {
    const row = await d.plat.approval(c.p.id, s(r.path[3], 60)); let ended = false;
    if (row?.kind === RECOVERY_ADMIN && row.status === "Approved") {
      if (row.requestedBy !== c.p.id) return err(403, "Only the requester can withdraw a request.");
      if (!(await endRecoveryLink(d, String(row.payload.userId), { requestId: row.id }))) return err(409, "Its link was used or has ended, so there is nothing left to withdraw.");
      ended = true; const entry = h.entry(d, r, c.p, c.a, "password.recovery.withdrawn", `${row.payload.person} (${row.payload.company}); the unused link was ended; request ${row.id}`);
      await d.store.audit(entry); await d.store.audit({ ...entry, tenantId: String(row.payload.tenantId), space: "ws" });
    }
    const o = await d.plat.withdrawApproval({ id: c.p.id, role: c.a.role }, s(r.path[3], 60), d.now(), (action, target) => h.entry(d, r, c.p, c.a, action, target), ended);
    return "error" in o ? err(o.code, o.error) : ok({ status: o.status });
  });

  /* ---------- sign-in blocks ---------- */
  const blocks = staff(async (d) => {
    const idx = (await d.store.kvGet<string[]>("ipblocks", "index")) ?? []; const now = d.now(); const out = [];
    for (const ip of idx.slice(0, 500)) { const rec = await d.store.kvGet<{ level: number; until: number; blocks: number; lastBlockAt: number }>("ip", ip); if (rec && rec.until > now) out.push({ ip, level: rec.level, until: rec.until, blocks: rec.blocks, since: rec.lastBlockAt }); }
    return ok({ blocks: out.sort((a, b) => b.until - a.until) });
  });
  const lift = elevated(async (d, r, c) => {
    const ip = s(r.path[3], 64); const why = s(r.body.reason); if (why.length < MIN_REASON) return err(400, `Give a reason of at least ${MIN_REASON} characters (who asked, how you verified them, the ticket).`);
    const rec = await d.store.kvGet<{ level: number; until: number; fails: number[] }>("ip", ip); if (!rec || rec.until <= d.now()) return err(404, "That address is not blocked.");
    const was = rec.level; rec.until = 0; rec.level = 0; rec.fails = []; await d.store.kvSet("ip", ip, rec, 30 * DAY);
    const ticket = (await d.plat.elevation(c.p.id, d.now(), elevationSession(c.s.idHash)))?.ticket ?? "none"; // GAP-087: the live elevation's ticket, as CONTROLS AUTH-04 says
    await d.store.audit(h.entry(d, r, c.p, c.a, "auth.ip.unblocked", `${ip}: level ${was} lifted; reason: ${why}; ticket ${ticket}`));
    return ok({ ip });
  });
  /* ---------- account erasure (EDGE-19, erasure.ts): elevated super admins; a second one approves ---------- */
  /** The records in a read-only unit of work; the people's names after it (connGuard.ts). */
  const erasureRecs = (d: Deps, r: Req, c: Ctx) => pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => erasureRecords(t), { read: true });
  const erasures = staff(async (d, r, c) => ok(await listErasures(d, await erasureRecs(d, r, c), d.now())));
  const erasureRequest = elevated(async (d, r, c) => {
    const m = meta(r); if (m.bad) return err(400, m.bad);
    const who = await requestErasure(d, s(r.body.email, 254)); if ("error" in who) return err(409, who.error);
    if (who.userId === c.p.id) return err(403, "Segregation of duties: you cannot ask to erase your own account.");
    const named = await erasureReasonBlock(d, who.userId, m.reason); if (named) return err(400, named);
    const scheduled = (await erasureRecs(d, r, c)).some((x) => x.userId === who.userId && x.status === "Scheduled");
    if (scheduled) return err(409, "An erasure is already scheduled for this account.");
    return request(d, r, c, ERASE_KIND, who.userId, `Erase account ${who.masked}; ticket ${m.ticket}`, { userId: who.userId, email: who.masked, reason: m.reason, ticket: m.ticket }, [who.userId]);
  });
  const erasureCancel = elevated(async (d, r, c) => {
    const id = s(r.path[2], 40);
    if (s(r.body.reason).length < MIN_REASON) return err(400, `Give a reason of at least ${MIN_REASON} characters.`);
    const named = await erasureReasonBlock(d, id, s(r.body.reason)); if (named) return err(400, named);
    await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => cancelErasure(d, t, id, c.p.person, s(r.body.reason)));
    return ok();
  });
  const erasureComplete = elevated(async (d, r, c) => {
    const id = s(r.path[2], 40);
    return ok(await completeErasure(d, pstoreOf(d), actorOf(c, r), id)); // its own short units of work (erasure.ts)
  });
  /* ---------- closing a company (GAP-077, closure.ts, migration 0022): closing and cancelling are four-eyes between elevated super admins ---------- */
  const closures = staff(async (d, r, c) => {
    const held = await d.plat.companyHolds(c.p.id); // BP-010: read before the store's unit of work (connGuard.ts)
    return ok((await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => listClosures(t), { read: true })).map((x) => ({ ...x, holds: x.status === "Window" ? heldLabels(held.get(x.tenantId) ?? []) : [] })));
  });
  /** Asks to close a company (Active or Suspended, no closure open): another elevated super admin approves; the company is then suspended
   *  and deleted after a 30-day export window. */
  const closeRequest = elevated(async (d, r, c) => {
    const m = meta(r); if (m.bad) return err(400, m.bad);
    const ref = s(r.body.ref, 40).toLowerCase(); const co = (await d.plat.companies(c.p.id, d.now())).find((x) => x.ref === ref); if (!co) return err(404, "Company not found.");
    if (co.status === "Closed") return err(409, "This company is already closed.");
    const held = closeHoldBlock(co.name, (await d.plat.companyHolds(c.p.id)).get(co.id) ?? [], co.status === "Suspended"); if (held) return err(409, held); // BP-010
    if (await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => openClosure(t, co.id), { read: true })) return err(409, "A closure is already open for this company.");
    if (await d.plat.pendingApproval(c.p.id, "platform-company-suspend", co.id, d.now()) || await d.plat.pendingApproval(c.p.id, "platform-company-reactivate", co.id, d.now())) return err(409, "A request for this company is already pending.");
    return request(d, r, c, CLOSE_KIND, co.id, `Close company ${co.ref} (${co.name}): suspend now, delete after a ${EXPORT_WINDOW_MS / 86_400_000}-day export window; ticket ${m.ticket}`,
      { companyId: co.id, ref: co.ref, name: co.name, company: co.name, reason: m.reason, ticket: m.ticket });
  });
  /** Asks to cancel an open closure during its export window: another elevated super admin approves; access comes back then. */
  const closeCancel = elevated(async (d, r, c) => {
    const m = meta(r); if (m.bad) return err(400, m.bad);
    const id = s(r.path[2], 40);
    const cur = await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => openClosure(t, id), { read: true });
    if (!cur) return err(404, "No closure is open for this company.");
    // BP-010: once the window has ended under a legal hold nothing is deleted, and cancelling is how the company's admins get to the hold
    if (d.now() >= cur.data.exportUntil && !(await d.plat.companyHolds(c.p.id)).get(id)) return err(409, "The export window has ended; the company is being deleted.");
    return request(d, r, c, CANCEL_CLOSE_KIND, id, `Cancel the closure of ${cur.data.ref} (${cur.data.name}): give access back; ticket ${m.ticket}`,
      { companyId: id, ref: cur.data.ref, company: cur.data.name, reason: m.reason, ticket: m.ticket });
  });
  /* ---------- retention purge (EDGE-19 step 2, purge.ts, migration 0017): deletion on is four-eyes; off is immediate ---------- */
  const purge = staff(async (d, r, c) => {
    const st = await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => purgeState(t), { read: true });
    const pending = await d.plat.pendingApproval(c.p.id, PURGE_KIND, "settings", d.now());
    return ok({ settings: st.settings, firstRunAt: st.firstRunAt, deletionFrom: st.deletionFrom, open: st.deletionFrom !== null && d.now() >= st.deletionFrom, pending, cronConfigured: cronSecretOf(d).length >= 32, runs: st.runs.slice(0, 60).map(runSummary) });
  });
  /** BP-011: the scheduler's last completed run and its result (counts per job; scheduler.ts). */
  const jobs = staff(async (d, _r, c) => ok({ ...(await jobsView(d)), chains: await brokenChains(d, c.p.id) }));
  /** BP-032: asks to end an audit chain's broken record, once it was repaired; another elevated super admin approves. */
  const chainClear = elevated(async (d, r, c) => {
    const m = meta(r); if (m.bad) return err(400, m.bad);
    const x = (await brokenChains(d, c.p.id)).find((y) => y.scope === s(r.path[2], 64)); if (!x) return err(404, "This audit chain has no broken record.");
    return request(d, r, c, CHAIN_CLEAR_KIND, x.scope, `Record the repair of the audit chain of ${x.companyRef} (broken at entry ${x.n}); ticket ${m.ticket}`,
      { scope: x.scope, ref: x.companyRef, company: x.companyRef, n: x.n, why: x.reason, foundAt: x.at, reason: m.reason, ticket: m.ticket });
  });
  const purgeRun = staff(async (d, r, c) => {
    const id = s(r.path[3], 80);
    const rec = await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => t.get<PurgeReport>("purge-run", id), { read: true });
    return rec ? ok(rec.data) : err(404, "No such run.");
  });
  const purgeDeletion = elevated(async (d, r, c) => {
    if (r.body.on === true) {
      const m = meta(r); if (m.bad) return err(400, m.bad);
      const st = await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => purgeState(t), { read: true });
      const bad = enableBlock(st, d.now()); if (bad) return err(409, bad);
      return request(d, r, c, PURGE_KIND, "settings", `Switch on retention deletion; ticket ${m.ticket}`, { reason: m.reason, ticket: m.ticket });
    }
    if (r.body.on === false) {
      const why = s(r.body.reason); if (why.length < MIN_REASON) return err(400, `Give a reason of at least ${MIN_REASON} characters.`);
      await pstoreOf(d).tx(actorOf(c, r), d.now(), (t) => switchOff(t, c.p.person, why));
      return ok();
    }
    return err(400, "Say whether to switch deletion on or off.");
  });
  void reasonBlock; void ({} as Entry);

  return {
    "GET admin/billing": billingData, "POST admin/billing/accounts": accountSave, "POST admin/billing/pricing": pricing, "POST admin/billing/issue": issue, "GET admin/billing/accounts/:id/contact": contactState,
    "POST admin/billing/invoices/:id/:action": finance, "POST admin/billing/invoices/:id/payment-link/create": payLink, "POST admin/billing/invoices/:id/email/send": sendInvoice, "POST admin/billing/plan-requests/:id/:decision": planDecide,
    "POST admin/billing/accounts/:id/add-ons/:action": addOnSwitch,
    "GET admin/rates": ratesData, "POST admin/rates/refresh": refresh, "POST admin/rates/:code/:action": rateAction,
    "GET admin/mfa": mfaData, "POST admin/mfa/requests": mfaRequest, "POST admin/mfa/requests/:id/withdraw": mfaWithdraw, "GET admin/mfa/contact/:tenantId/:userId": mfaContact,
    "GET admin/security/blocks": blocks, "POST admin/security/blocks/:ip/lift": lift,
    "GET admin/erasures": erasures, "POST admin/erasures": erasureRequest, "POST admin/erasures/:id/cancel": erasureCancel, "POST admin/erasures/:id/complete": erasureComplete,
    "GET admin/closures": closures, "POST admin/closures": closeRequest, "POST admin/closures/:id/cancel": closeCancel,
    "GET admin/jobs": jobs, "POST admin/audit-chains/:scope/clear": chainClear, "GET admin/purge": purge, "GET admin/purge/runs/:id": purgeRun, "POST admin/purge/deletion": purgeDeletion,
  };
}

/** Closes the earlier payment pages of an invoice (the admin's link and the company's own), so a new one never makes it payable twice. */
export async function expireEarlier(p: Payments, inv: Invoice, checkouts: { invoiceId: string; session: string }[]) {
  const ids = new Set([inv.checkout?.id, ...checkouts.filter((x) => x.invoiceId === inv.id).map((x) => x.session)].filter((x): x is string => !!x));
  for (const id of [...ids].slice(-20)) await p.expire(id);
}

/** The payment provider's webhook (Stripe): authenticated by its signature over the raw body, never by a cookie. Each event once. */
export async function stripeWebhook(d: Deps, r: Req): Promise<Res> {
  const p = d.payments === undefined ? stripeFromEnv(process.env, d.net) : d.payments; if (!p) return err(404, "Not found.");
  if (!r.raw || !stripeSignatureOk(r.headers["stripe-signature"], r.raw, p.webhookSecret, d.now())) return err(400, "Invalid signature.");
  let ev: { id?: string; type?: string; livemode?: boolean; data?: { object?: Record<string, unknown> } };
  try { ev = JSON.parse(Buffer.from(r.raw).toString("utf8")); } catch { return err(400, "Send valid JSON."); }
  if (!ev.id || !/^evt_[A-Za-z0-9]{6,80}$/.test(ev.id)) return err(400, "Unknown event.");
  if (!!ev.livemode !== (p.mode === "live")) return err(400, "This event belongs to the other mode (test or live)."); // never mix test and live
  return answer(() => pstoreOf(d).tx({ id: null, name: "Payment provider", ip: r.ip, system: "billing-webhook" }, d.now(), async (t) => {
    if (await t.get("billing-provider-event", ev.id!)) return ok({ received: true, duplicate: true });
    await t.insert("billing-provider-event", ev.id!, null, { type: String(ev.type).slice(0, 80), at: t.now });
    const o = ev.data?.object ?? {};
    if (ev.type === "checkout.session.completed" && o.payment_status === "paid") {
      const invId = String((o.metadata as Record<string, string> | undefined)?.invoice ?? o.client_reference_id ?? "");
      const rec = await t.get<Invoice>("billing-invoice", invId); if (!rec) return ok({ received: true, ignored: "unknown invoice" });
      const inv = rec.data; const amount = Number(o.amount_total); const cur = String(o.currency ?? "").toUpperCase();
      if (!(amount > 0) || !Number.isSafeInteger(amount)) return ok({ received: true, ignored: "no amount" });
      // money received is always recorded; what does not fit the invoice is kept apart for a person to review (and refund in the provider)
      const session = String(o.id ?? ""); const known = session && (inv.checkout?.id === session || (await t.list<{ invoiceId: string; session: string }>("billing-checkout", inv.tenantId)).some((x) => x.data.invoiceId === inv.id && x.data.session === session));
      const due = outstanding(inv);
      const review = cur !== inv.currency ? `paid in ${cur || "an unknown currency"}, the invoice is in ${inv.currency}` : inv.status !== "Open" ? `the invoice is ${inv.status.toLowerCase()}` : !known ? "the payment page is not one Selvara created for this invoice" : amount > due ? `${money(amount - due, inv.currency)} more than was due` : "";
      const apply = cur === inv.currency && inv.status === "Open";
      const id = `E-${await t.next("billing-entry", 0)}`;
      await t.insert("billing-entry", id, inv.tenantId, { id, invoiceId: inv.id, type: apply ? "payment" : "unmatched", amount, currency: apply ? inv.currency : cur, at: t.now, by: "Payment provider", reason: `Card payment through the payment provider (${p.mode})`, ticket: "", provider: `stripe:${String(o.payment_intent ?? "")}`, review: review || undefined } satisfies Entry);
      if (apply) { inv.paid += amount; inv.providerPaid += amount; if (outstanding(inv) === 0) inv.status = "Paid"; await t.update("billing-invoice", rec.id, inv, rec.version); }
      await t.audit(review ? "invoice.payment.review" : "invoice.payment.received", `${inv.id} ${inv.ref}: ${money(amount, apply ? inv.currency : cur)} through the payment provider${review ? `; needs review: ${review}` : ""}`, "Billing", inv.tenantId);
    }
    return ok({ received: true });
  }));
}
