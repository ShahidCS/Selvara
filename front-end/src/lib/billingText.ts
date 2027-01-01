/* Production billing (programme group 8a): amounts arrive from the server in minor units (cents) and are only formatted here; the server
   computes every amount, tax and balance. Shared by the Admin Console's Billing and the workspace's Billing & Invoices. */
export const minorMoney = (minor: number, cur: string) => {
  try { return new Intl.NumberFormat("en-GB", { style: "currency", currency: cur }).format((Number(minor) || 0) / 100); }
  catch { return `${((Number(minor) || 0) / 100).toFixed(2)} ${cur}`; }
};
export interface InvoiceLike {
  id: string; company?: string; ref?: string; from: string; to: string; issued: string; due: string; currency: string;
  lines: { text: string; qty: number; unit: number; amount: number }[]; subtotal: number; taxType: string; taxRate: number; tax: number; total: number;
  paid: number; credited: number; refunded: number; outstanding: number; status: string;
}
/** A plain-text copy of an invoice, as the ledger holds it (a draft layout for finance review). */
export function invoiceText(i: InvoiceLike, company: string) {
  const m = (x: number) => minorMoney(x, i.currency);
  return [
    `Invoice ${i.id}`, `Customer: ${company}`, `Issued: ${i.issued}    Due: ${i.due}`, `Period: ${i.from} to ${i.to}`, "",
    ...i.lines.map((l) => `${l.text}  ${l.qty} x ${m(l.unit)} = ${m(l.amount)}`), "",
    `Subtotal: ${m(i.subtotal)}`, `${i.taxType} ${i.taxRate} %: ${m(i.tax)}`, `Total: ${m(i.total)}`,
    `Paid: ${m(i.paid)}    Credited: ${m(i.credited)}    Refunded: ${m(i.refunded)}`, `Still due: ${m(i.outstanding)}`, `Status: ${i.status}`, "",
    "Pay by bank transfer with the invoice number as the reference, or by card where your account offers it.",
  ].join("\n");
}
/** Why the plan that already comes with the next period cannot be asked for again. */
export const PLAN_COMING = "You change to that plan from your next period already";
/** A plan in the Change plan form: how it is marked, and why it cannot be asked for. The current plan can be kept while a change is pending. */
export function planChoice(name: string, current: string, pending: string | null): { mark: string; why: string | undefined } {
  if (name === pending) return { mark: "from your next period", why: PLAN_COMING };
  return name !== current ? { mark: "", why: undefined } : pending ? { mark: "current; choose it to keep it", why: undefined } : { mark: "current", why: "That is already your plan" };
}
/** The plan the form starts with: the current one while a change is pending, else one that can be asked for; "" when there is none. */
export const firstPlan = (listed: readonly string[], current: string, pending: string | null): string =>
  (pending && listed.includes(current) ? current : listed.find((n) => n !== current && !planChoice(n, current, pending).why)) ?? "";
/** What accepting or declining a plan request does, for the super admin who decides it (`pending`: the change that already waits). */
export function planDecisionText(accept: boolean, asked: string, current: string, pending: string | null): { intro: string; done: string } {
  const read = "Its Company Admins and Billing admins see your reason."; const keep = asked === current;
  if (!accept) return { intro: `${pending ? `The change to ${pending} still applies from the company's next billing period.` : "The company keeps its plan."} ${read}`, done: "Declined" };
  return keep ? { intro: `The company keeps ${asked}.${pending ? ` Its pending change to ${pending} is cancelled.` : ""}`, done: `Accepted: the company keeps ${asked}` }
    : { intro: `${asked} applies from the company's next billing period; nothing is charged pro rata.`, done: "Accepted: it applies from the next invoice" };
}
