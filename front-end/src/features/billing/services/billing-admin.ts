/* Platform-admin Billing stubs (pricing catalogue, invoice mark-paid / retry / void). Mock mode mutates the in-memory CUSTOMERS and the shared PLANS
 * (the workspace Billing view reads the same price list, as in the prototype); the caller does adminLog / toast.
 * Money: the prototype stores amounts as plain numbers in major units and never computes totals on the client except MRR (a sum of integers).
 * Ported as-is; the real API MUST hold amounts as integer minor units, compute tax/totals/balance server-side, and make each invoice transition
 * idempotent (client request id + state precondition) and audited in the same transaction. This UI never collects card numbers. */
import seed from "@/features/billing/data/billingAdminSeed.json";
import { adminLog } from "@/lib/adminAudit";
import { createAdminApproval, decideAdminApproval, withdrawAdminApproval } from "@/lib/adminApprovals";
import type { Approval } from "@/lib/approvals";
import { ELEV_REASON_MIN, assertElevated, ticketNote, validTicket } from "@/lib/elevation";
import { money, nowStampUTC } from "@/lib/format";
import { CUSTOMERS, RATES } from "@/lib/platform";
import { modAllowed } from "@/lib/rbac";
import { clampText } from "@/lib/security";
import { SOD, SodError, assertRole, getActor } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { ApiError, apiFetch, viaApi } from "@/services/http";
import { PLANS } from "@/services/billing";
import { PLAN_MODULES, findCustomer } from "@/services/customers";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const MODULE_PRICING: Record<string, number> = JSON.parse(JSON.stringify(seed.MODULE_PRICING));
export const USAGE_PRICING: Record<string, number> = JSON.parse(JSON.stringify(seed.USAGE_PRICING));
export const USAGE_KEYS: [string, string][] = [["screenings", "Per screening"], ["idv", "Per identity verification"], ["storageGB", "Per GB / month"]];
/** Sane upper bounds for manual price entry (added: the source only clamped at 0). */
export const MAX_PRICE = 1_000_000; export const MAX_UNIT_PRICE = 1000;

/** Module access (support and super): browsing. Every MUTATION also needs an active elevation (docs/security/SOD_MATRIX.md section 2). */
export const billingCanManage = (roleId: string) => modAllowed(roleId, "admin", "billing");
/** Deny by default for mutations: module access, role (super / super2 / support as the source allowed), then elevation. Support can never elevate. */
function guard(what = "billing changes", ...roles: string[]) {
  if (!billingCanManage(appStore.get().role)) throw new ApiError(403, "Not authorized");
  assertRole(what, ...(roles.length ? roles : ["super", "support"])); assertElevated();
}
const audit = (action: string, object: string, o: { tenant?: string; before?: string; after?: string; basis?: string } = {}) =>
  adminLog(action, object, { ...o, after: (o.after || "") + ticketNote(), categories: ["Billing"] });
const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });

/** Tax line shown on billing screens. Reads the applied seed RATES list (the prototype's billing screens read RATES, not the Rates module's editable copy). */
export const rateForCurrency = (cur: string) => RATES.find((r: any) => r.currency === cur);

export interface PricingInput { plans: Record<string, number>; modules: Record<string, number>; usage: Record<string, number> }
export type PriceGroup = keyof PricingInput;
/** A refusal about one price: its group and key, so the form shows the message under that field. */
export interface PricingError { group: PriceGroup; key: string; msg: string }
/** " for Starter", " for Third-Party Risk", " per screening": the field a message is about, in its own words. */
const priceOf = (g: PriceGroup, k: string) => {
  if (g !== "usage") return " for " + k;
  const label = USAGE_KEYS.find((x) => x[0] === k)?.[1] ?? k; return " " + label.charAt(0).toLowerCase() + label.slice(1);
};
/** Deny by default: a price is a number from 0 to its maximum; plan and module prices are whole dollars. null when it is valid. */
export function priceError(g: PriceGroup, k: string, n: unknown): string | null {
  const max = g === "usage" ? MAX_UNIT_PRICE : MAX_PRICE; const of = priceOf(g, k);
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return `Enter a price of 0 or more${of}.`;
  if (g !== "usage" && !Number.isInteger(n)) return `Enter a whole number of dollars${of}.`;
  if (n > max) return `Enter a price of ${max.toLocaleString("en-US")} or less${of}.`;
  return null;
}
/** Every price in form order: plans, then modules, then usage. */
const priceKeys = (): [PriceGroup, string][] => [
  ...Object.keys(PLANS).map((k): [PriceGroup, string] => ["plans", k]), ...PLAN_MODULES.map((k): [PriceGroup, string] => ["modules", k]), ...USAGE_KEYS.map(([k]): [PriceGroup, string] => ["usage", k]),
];
/** The first invalid price in form order, or null. */
function pricingError(v: PricingInput): PricingError | null {
  for (const [g, k] of priceKeys()) { const msg = priceError(g, k, v?.[g]?.[k]); if (msg) return { group: g, key: k, msg }; }
  return null;
}
/** Prototype: billingSavePricing. A blank, negative, non-numeric or out-of-range value is refused and names its field (the source saved it as 0).
 *  Plan and module prices are whole dollars; usage prices are rounded to cents. */
export function parsePricing(raw: { plans: Record<string, string>; modules: Record<string, string>; usage: Record<string, string> }): PricingInput | PricingError {
  const num = (s: unknown) => { const t = String(s ?? "").trim(); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN; };
  const out: PricingInput = { plans: {}, modules: {}, usage: {} };
  for (const [g, k] of priceKeys()) {
    const n = num(raw[g]?.[k]); const msg = priceError(g, k, n); if (msg) return { group: g, key: k, msg };
    out[g][k] = g === "usage" ? Math.round(n * 100) / 100 : n;
  }
  return out;
}
export const isPricingError = (v: PricingInput | PricingError): v is PricingError => "msg" in v;
/** What would change, as "Professional $1,650.00 → $1,500.00"; empty when nothing changes. */
function pricingDiff(v: PricingInput): string[] {
  const now: PricingInput = { plans: Object.fromEntries(Object.keys(PLANS).map((k) => [k, PLANS[k].price])), modules: { ...MODULE_PRICING }, usage: { ...USAGE_PRICING } };
  const name = (g: PriceGroup, k: string) => (g === "usage" ? USAGE_KEYS.find((x) => x[0] === k)?.[1] ?? k : k);
  return priceKeys().filter(([g, k]) => Number(now[g][k] ?? 0) !== v[g][k]).map(([g, k]) => `${name(g, k)} ${money(Number(now[g][k] ?? 0), "USD")} → ${money(v[g][k], "USD")}`);
}
interface PricingPayload extends PricingInput { reason: string; ticket: string; summary: string }
export type PricingOutcome = { outcome: "pending"; approval: Approval; message: string };
const PRICING_KIND = "billing.pricing";
/** A price-list change is four-eyes, as in production (server/admin8.ts, "billing.pricing"): an elevated super admin requests it with a reason and a
 *  ticket; nothing changes until a DIFFERENT elevated super admin approves it in the Billing page's pending approvals (decideFinance). */
export function savePricing(v: PricingInput, reasonRaw: string, ticketRaw: string) {
  return viaApi<PricingOutcome>(() => {
    guard("pricing changes", "super");
    const bad = pricingError(v); if (bad) throw new SodError(bad.msg);
    const reason = clampText(reasonRaw, 300); if (reason.length < ELEV_REASON_MIN) throw new SodError(`Enter a reason of at least ${ELEV_REASON_MIN} characters.`);
    const ticket = String(ticketRaw || "").trim(); if (!validTicket(ticket)) throw new SodError("Enter a ticket reference such as FIN-1234.");
    const diff = pricingDiff(v); if (!diff.length) throw new SodError("Change at least one price before sending it for approval.");
    const summary = diff.join("; ");
    const payload: PricingPayload = { plans: { ...v.plans }, modules: { ...v.modules }, usage: { ...v.usage }, reason, ticket, summary };
    const approval = createAdminApproval({ kind: PRICING_KIND, title: `Price change: ${clampText(summary, 200)} (${ticket})`, subject: "price-list", payload: { ...payload }, ticket });
    return { outcome: "pending" as const, approval, message: "Pricing change sent for approval by a second super admin" };
  }, () => post<PricingOutcome>("/billing/pricing", { ...v, reason: reasonRaw, ticket: ticketRaw }));
}
/** Applies an approved price-list change (checked again first) and records initiator, approver, reason and ticket. */
function applyPricing(p: PricingPayload, approver: string, initiator: string) {
  const bad = pricingError(p); if (bad) throw new SodError(bad.msg);
  Object.keys(PLANS).forEach((pn) => { PLANS[pn].price = p.plans[pn]; });
  PLAN_MODULES.forEach((m) => { MODULE_PRICING[m] = p.modules[m]; });
  USAGE_KEYS.forEach(([k]) => { USAGE_PRICING[k] = p.usage[k]; });
  adminLog("pricing.updated", "Plan, module and usage pricing", { after: `${p.summary}; reason: ${p.reason}; ticket ${p.ticket}; initiator ${initiator}; second approver ${approver}`, categories: ["Billing"] });
}

/** Prototype: invoiceAction (looked up by invoice id instead of array index). "Mark paid" is no longer a plain action: it is a manual override and goes
 *  through financeRequest (dual control). A void is a request too (requestVoid). Only Retry remains here, with elevation + audit. */
export type InvoiceAction = "Retry";
export function invoiceAction(cid: string, invId: string, action: InvoiceAction) {
  return viaApi<{ id: string; name: string }>(() => {
    if (action !== "Retry") throw new ApiError(400, "Unknown action");
    guard("payment retries"); const c = findCustomer(cid); if (!c) throw new ApiError(404, "Unknown customer");
    const iv = c.invoices.find((x: any) => x.id === invId); if (!iv) throw new ApiError(404, "Unknown invoice");
    if (iv.status !== "Past due") throw new SodError("Invoice is not past due.");
    if (billingStopped(c)) { audit("invoice.payment_retry.refused", iv.id + ", " + c.name + ": the company is " + stoppedWord(c), { tenant: cid }); throw new SodError(BILLING_STOPPED); }
    audit("invoice.payment_retried", iv.id + ", " + c.name, { tenant: cid });
    return { id: iv.id, name: c.name };
  }, () => post<{ id: string; name: string }>(`/billing/${encodeURIComponent(cid)}/invoices/${encodeURIComponent(invId)}/${action.toLowerCase()}`, {}));
}

/* ---------- void: owner decision 2026-12-06, every void needs a second elevated super admin, as a write-off does, whatever the amount ---------- */
export const VOID_KIND = "billing.void";
interface VoidPayload { cid: string; invId: string; reason: string; ticket: string; summary: string }
function voidTarget(cid: string, invId: string) {
  const c = findCustomer(cid); if (!c) throw new ApiError(404, "Unknown customer");
  const iv = c.invoices.find((x: any) => x.id === invId); if (!iv) throw new ApiError(404, "Unknown invoice");
  if (iv.status === "Void") throw new SodError("Invoice is already void.");
  return { c, iv };
}
/** Asks to void an invoice: reason (>= 15 characters) and ticket; an elevated super admin asks, a DIFFERENT elevated super admin approves it
 *  (Pending approvals on the Billing page; 24 hours). Nothing changes until then. */
export function requestVoid(cid: string, invId: string, reasonRaw: string, ticketRaw: string) {
  return viaApi<FinanceOutcome>(() => {
    guard("voiding an invoice", "super");
    const reason = clampText(reasonRaw, 300); if (reason.length < ELEV_REASON_MIN) throw new SodError(`Enter a reason of at least ${ELEV_REASON_MIN} characters.`);
    const ticket = String(ticketRaw || "").trim(); if (!validTicket(ticket)) throw new SodError("Enter a ticket reference such as FIN-1234.");
    const { c, iv } = voidTarget(cid, invId);
    const summary = `Void ${money(invTotal(iv), String(iv.cur || c.currency))}`;
    const p: VoidPayload = { cid, invId, reason, ticket, summary };
    const approval = createAdminApproval({ kind: VOID_KIND, title: `${summary} on ${invId}, ${c.name} (${ticket})`, subject: cid + "/" + invId, payload: { ...p }, ticket });
    return { outcome: "pending" as const, approval, message: `Void of ${invId} sent for approval by a second super admin` };
  }, () => post<FinanceOutcome>(`/billing/${encodeURIComponent(cid)}/invoices/${encodeURIComponent(invId)}/void`, { reason: reasonRaw, ticket: ticketRaw }));
}
function applyVoid(p: VoidPayload, approver: string, initiator: string) {
  const { c, iv } = voidTarget(p.cid, p.invId); const before = iv.status;
  iv.status = "Void";
  adminLog("invoice.voided", p.invId + ", " + c.name, { tenant: p.cid, before, after: `Void; ${p.summary}; reason: ${p.reason}; ticket ${p.ticket}; initiator ${initiator}; second approver ${approver}`, categories: ["Billing"] });
}

/* ---------- finance dual control: credit, refund, write-off, manual mark paid (docs/security/SOD_MATRIX.md section 3) ---------- */
export type FinanceKind = "credit" | "refund" | "writeoff" | "markpaid";
export const FINANCE_LABEL: Record<FinanceKind, string> = { credit: "Credit", refund: "Refund", writeoff: "Write-off", markpaid: "Mark paid (manual override)" };
export const FINANCE_KINDS = Object.keys(FINANCE_LABEL) as FinanceKind[];
export interface FinanceInput { kind: FinanceKind; cid: string; invId: string; amount: number; reason: string; ticket: string }
interface FinancePayload { kind: FinanceKind; cid: string; invId: string; amount: number; cur: string; usd: number | null; reason: string; ticket: string; summary: string }
export type FinanceOutcome = { outcome: "applied"; message: string } | { outcome: "pending"; approval: Approval; message: string };
const r2 = (n: number) => Math.round(n * 100) / 100;
const invTotal = (iv: any) => r2((Number(iv.amount) || 0) + (Number(iv.tax) || 0));
/** USD value using the billing screens' rate logic (RATES list, rate = units per 1 USD). A currency without an applied rate gives null, which is
 *  treated as ABOVE the threshold (deny by default: it goes to a second approver). */
export function toUsd(amount: number, cur: string): number | null {
  if (cur === "USD") return amount;
  const row = rateForCurrency(cur);
  if (!row || row.status === "Held" || !Number.isFinite(row.rate) || row.rate <= 0) return null;
  return r2(amount / row.rate);
}
/** True when one elevated super admin may complete the action alone. Write-offs never can. */
export const needsSecondApprover = (kind: FinanceKind, usd: number | null) => kind === "writeoff" || usd === null || usd > SOD.FINANCE_DUAL_USD;

function financeTarget(kind: FinanceKind, cid: string, invId: string, amount: number) {
  const c = findCustomer(cid); if (!c) throw new ApiError(404, "Unknown customer");
  const iv = c.invoices.find((x: any) => x.id === invId); if (!iv) throw new ApiError(404, "Unknown invoice");
  const total = invTotal(iv);
  if (iv.status === "Void") throw new SodError("Invoice is void.");
  if (kind === "markpaid" || kind === "writeoff") { if (iv.status !== "Past due") throw new SodError("Invoice is not past due."); if (amount !== total) throw new SodError("This action covers the full invoice total."); }
  if (kind === "refund") { if (iv.status !== "Paid") throw new SodError("Only paid invoices can be refunded."); if (amount > r2(total - (iv.refunded || 0))) throw new SodError("Refund exceeds the amount still refundable."); }
  if (kind === "credit" && amount > total) throw new SodError("Credit exceeds the invoice total.");
  return { c, iv, total };
}
function applyFinance(p: FinancePayload, approver?: string, initiator = getActor().name) {
  const { c, iv } = financeTarget(p.kind, p.cid, p.invId, p.amount);
  const before = iv.status;
  if (p.kind === "markpaid") { iv.status = "Paid"; if (c.invoices.every((x: any) => x.status !== "Past due")) { c.balance = 0; if (c.status === "Past due") c.status = "Active"; } }
  else if (p.kind === "writeoff") { iv.status = "Written off"; c.balance = Math.max(0, r2((c.balance || 0) - p.amount)); if (c.invoices.every((x: any) => x.status !== "Past due") && c.status === "Past due") c.status = "Active"; }
  else if (p.kind === "refund") iv.refunded = r2((iv.refunded || 0) + p.amount);
  else { iv.credited = r2((iv.credited || 0) + p.amount); c.balance = Math.max(0, r2((c.balance || 0) - p.amount)); }
  adminLog("invoice." + p.kind + ".applied", p.invId + ", " + c.name, {
    tenant: p.cid, before, after: `${p.summary}; reason: ${p.reason}; ticket ${p.ticket}; initiator ${initiator}${approver ? "; second approver " + approver : "; single elevated super admin (<= USD " + SOD.FINANCE_DUAL_USD + ")"}`, categories: ["Billing"],
  });
}
/** Credit, refund, write-off or manual mark paid. Reason (>= 15 chars) and ticket are required. <= USD threshold: applied by this elevated super admin and audited;
 *  above it (or unknown USD value) and every write-off: a pending approval that a DIFFERENT elevated super admin must approve. */
export function financeRequest(i: FinanceInput) {
  return viaApi<FinanceOutcome>(() => {
    guard(FINANCE_LABEL[i.kind] + " requests", "super");
    if (!FINANCE_KINDS.includes(i.kind)) throw new ApiError(400, "Unknown action");
    const reason = clampText(i.reason, 300); if (reason.length < ELEV_REASON_MIN) throw new SodError(`Enter a reason of at least ${ELEV_REASON_MIN} characters.`);
    const ticket = String(i.ticket || "").trim(); if (!validTicket(ticket)) throw new SodError("Enter a ticket reference such as FIN-1234.");
    const amount = r2(Number(i.amount)); if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_PRICE * 1000) throw new SodError("Enter an amount greater than 0.");
    const { c, iv } = financeTarget(i.kind, i.cid, i.invId, amount);
    const cur = String(iv.cur || c.currency); const usd = toUsd(amount, cur);
    const summary = `${FINANCE_LABEL[i.kind]} ${money(amount, cur)}${usd !== null && cur !== "USD" ? " (about " + money(usd, "USD") + ")" : ""}`;
    const p: FinancePayload = { kind: i.kind, cid: i.cid, invId: i.invId, amount, cur, usd, reason, ticket, summary };
    if (!needsSecondApprover(i.kind, usd)) { applyFinance(p); return { outcome: "applied" as const, message: summary + " applied on " + i.invId }; }
    const approval = createAdminApproval({ kind: "billing." + i.kind, title: `${summary} on ${i.invId}, ${c.name} (${ticket})`, subject: i.cid + "/" + i.invId, payload: { ...p }, ticket });
    return { outcome: "pending" as const, approval, message: summary + " sent for approval by a second super admin" };
  }, () => post<FinanceOutcome>(`/billing/${encodeURIComponent(i.cid)}/invoices/${encodeURIComponent(i.invId)}/${i.kind}`, i));
}
const PREFIX = "billing.";
/** Approve or reject a pending finance or price-list request (different elevated super admin; reason >= 10 chars). Approval applies the change. */
export function decideFinance(id: string, ok: boolean, reason: string) {
  return viaApi<Approval>(() => decideAdminApproval(PREFIX, id, ok, reason,
    (a) => {
      if (a.kind === PRICING_KIND) { const bad = pricingError(a.payload as unknown as PricingPayload); if (bad) throw new SodError(bad.msg); return; }
      if (a.kind === VOID_KIND) { const v = a.payload as unknown as VoidPayload; voidTarget(v.cid, v.invId); return; }
      const p = a.payload as unknown as FinancePayload; financeTarget(p.kind, p.cid, p.invId, p.amount);
    },
    (a) => (a.kind === PRICING_KIND ? applyPricing(a.payload as unknown as PricingPayload, getActor().name, a.requestedBy)
      : a.kind === VOID_KIND ? applyVoid(a.payload as unknown as VoidPayload, getActor().name, a.requestedBy)
      : applyFinance(a.payload as unknown as FinancePayload, getActor().name, a.requestedBy))),
  () => post<Approval>(`/billing/approvals/${encodeURIComponent(id)}/${ok ? "approve" : "reject"}`, { reason }));
}
export function withdrawFinance(id: string) {
  return viaApi<Approval>(() => withdrawAdminApproval(PREFIX, id), () => post<Approval>(`/billing/approvals/${encodeURIComponent(id)}/withdraw`, {}));
}
/** As on the server (server/billing.ts billingStop): billing stops for a suspended customer (owner decision), one with an open closure and a
 *  closed one; the invoices already issued stay. Reactivating it, or cancelling the closure, bills normally again. */
const stoppedWord = (c: any) => (c?.status === "Closed" || c?.closure?.status === "Deleted" ? "closed" : c?.closure?.status === "Window" ? "closing" : "suspended");
export const billingStopped = (c: any): boolean => c?.status === "Suspended" || c?.status === "Closed" || c?.closure?.status === "Window" || c?.closure?.status === "Deleted";
export const BILLING_STOPPED = "Billing has stopped for this company: it is suspended, closing or closed. Invoices already issued are kept.";
/** Prototype: the "due" set for issueInvoices (everyone not on Trial, and not suspended, closing or closed). Nothing is generated in the demo. */
export const dueCustomers = () => Object.values(CUSTOMERS).filter((c: any) => c.status !== "Trial" && !billingStopped(c));
export function issueInvoices() {
  return viaApi<number>(() => {
    guard("issuing invoices"); const n = dueCustomers().length;
    for (const c of Object.values(CUSTOMERS).filter(billingStopped) as any[]) audit("invoice.refused", `${c.name}: no invoice issued, the company is ${stoppedWord(c)}`, { tenant: c.id });
    audit("invoices.issued", n + " customers, " + nowStampUTC().slice(0, 7), { basis: "Contract" }); return n;
  }, () => post<number>("/billing/invoices/issue", {}));
}
/** Prototype: resendInvoice (log + toast only). Authorization and existence check only. */
export function resendInvoice(cid: string, invId: string) {
  return viaApi<{ email: string; name: string }>(() => {
    guard("resending invoices"); const c = findCustomer(cid); if (!c || !c.invoices.some((x: any) => x.id === invId)) throw new ApiError(404, "Unknown invoice");
    audit("invoice.resent", invId + ", " + c.name + " (" + c.contact.email + ")", { tenant: cid });
    return { email: c.contact.email, name: c.name };
  }, () => post<{ email: string; name: string }>(`/billing/${encodeURIComponent(cid)}/invoices/${encodeURIComponent(invId)}/resend`, {}));
}
