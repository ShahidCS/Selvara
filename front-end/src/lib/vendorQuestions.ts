/* Custom vendor questions, a paid add-on (owner decision of 2026-12-06, evening answers 4 and 10; design approved 2026-12-07).
   Shared by the server (server/ws/vendorQuestions.ts, server/admin8.ts, server/billing.ts) and the demonstration (services/vendorQuestions.ts).
   - The add-on has a price on the platform's price list; changing a price is a request a second elevated super admin approves (as every
     price-list change). An elevated super admin turns it on or off for one company in the Admin Console (Billing), with a reason and a ticket,
     audited in the platform's log and the company's. It can be turned on only when the company has a billing account and the price list has a
     price for it, and it is billed on that company's invoices issued from then on.
   - While it is on, a Company Admin adds, edits or retires the company's own questions (Team & Rules › Vendor rules), each change audited.
     They are added after the tier's question set to every vendor questionnaire sent from then on. A questionnaire keeps its own copy.
   - Turning it off keeps the questions but stops adding them, and refuses every change to them. Without it, adding is refused (deny by
     default). Questions are never deleted: a retired question stays listed and is no longer added. */
import type { VendorQuestion } from "./vendorPolicy";

export const VENDOR_QUESTIONS_ADDON = "vendor-questions";
/** The add-ons the platform sells, by id: their names on the price list, on invoices and in the Admin Console. */
export const ADDONS: Readonly<Record<string, string>> = { [VENDOR_QUESTIONS_ADDON]: "Custom vendor questions" };
export const isAddOn = (v: unknown): v is string => typeof v === "string" && Object.prototype.hasOwnProperty.call(ADDONS, v);
export const addOnName = (id: string) => ADDONS[id] ?? id;
/** Whether a company's billing account has an add-on turned on (a missing or malformed list: off). */
export const addOnOn = (acc: { addOns?: unknown } | null | undefined, id: string = VENDOR_QUESTIONS_ADDON): boolean =>
  !!acc && Array.isArray(acc.addOns) && acc.addOns.includes(id);

export const QUESTION_MIN = 10; export const QUESTION_MAX = 500; export const EVIDENCE_MAX = 200;
/** At most this many questions are active at a time (retired ones are kept and do not count). */
export const MAX_ACTIVE = 50;
export const QUESTION_ID = /^CQ-\d{1,5}$/;
/** The domain the company's questions are listed under in a questionnaire. */
export const CUSTOM_DOMAIN = "Company questions";

export interface CustomQuestion {
  id: string; text: string; /** what to attach when the answer is Yes; empty: no evidence asked */ evidence: string; status: "Active" | "Retired";
  addedBy: string; addedAt: number; changedBy?: string; changedAt?: number; retiredBy?: string; retiredAt?: number;
}

/** One line of plain text: control characters dropped, runs of spaces and line breaks made one space. One character over the limit is kept,
 *  so the check below can say it is too long rather than cut it silently. */
const clean = (v: unknown, max: number) => (typeof v === "string"
  ? [...v].filter((ch) => { const c = ch.charCodeAt(0); return (c >= 32 && c !== 127) || c === 9 || c === 10 || c === 13; }).join("").replace(/\s+/g, " ").trim()
  : "").slice(0, max + 1);
/** A question as typed: its text (10 to 500 characters) and, optionally, the evidence to ask for when the answer is Yes (at most 200). */
export function questionInput(raw: { text?: unknown; evidence?: unknown }): { text: string; evidence: string } | { error: string } {
  const text = clean(raw?.text, QUESTION_MAX); const evidence = clean(raw?.evidence, EVIDENCE_MAX);
  if (text.length < QUESTION_MIN) return { error: `Write the question in at least ${QUESTION_MIN} characters.` };
  if (text.length > QUESTION_MAX) return { error: `A question has at most ${QUESTION_MAX} characters.` };
  if (evidence.length > EVIDENCE_MAX) return { error: `The evidence to ask for has at most ${EVIDENCE_MAX} characters.` };
  return { text, evidence };
}
/** The same text as another active question (case and spacing ignored): refused, so a questionnaire never asks twice. */
export const sameText = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, " ").trim() === b.toLowerCase().replace(/\s+/g, " ").trim();

/** A company question as a questionnaire asks it: every question needs an answer; one with evidence asks for a file when the answer is Yes. */
export const asVendorQuestion = (q: Pick<CustomQuestion, "id" | "text" | "evidence">): VendorQuestion =>
  ({ domain: CUSTOM_DOMAIN, id: q.id, text: q.text, critical: !!q.evidence, evidence: q.evidence });
/** The active questions, in the order they were added, as a questionnaire asks them. */
export const activeQuestions = (list: readonly CustomQuestion[]): VendorQuestion[] =>
  list.filter((q) => q.status === "Active").sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3))).map(asVendorQuestion);
export const customText = (n: number) => (n ? ` and ${n} company question${n === 1 ? "" : "s"}` : "");

export const ADDON_OFF = "Custom vendor questions is a paid add-on that is not turned on for your company. Ask the Selvara team to turn it on.";
export const ADMIN_ONLY = "Only a company admin can change the company's vendor questions.";
export const TOO_MANY = `A company has at most ${MAX_ACTIVE} active questions. Retire one first.`;
export const DUPLICATE = "Another active question already asks this.";
