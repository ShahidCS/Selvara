/* Resetting a company's only admin (owner decision 2026-12-29; SOD_MATRIX section 4). Another active Company Admin of the same company confirms
   an MFA reset or a password recovery that Selvara staff ask for; a Process Owner does not count (owner decision 2026-12-30), and the Company Owner
   is always one of the admins. When the company has no other active Company Admin, one of three contacts confirms it instead, called on a phone
   number already on record: the signatory of the contract, a contact the company officially nominated, or its billing contact. A named second
   person at Selvara decides, as for every reset. Shared by the server and the demonstration, which decide whether another Company Admin exists.
   A phone number is never kept here: only that the one on record was called. */
import { isSamePerson } from "./sod";
import { sameMailbox } from "./billingContact";

export const CONTACT_KINDS = ["signatory", "nominated", "billing"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export const CONTACT_LABEL: Record<ContactKind, string> = { signatory: "Signatory of the contract", nominated: "Contact the company officially nominated", billing: "Billing contact" };
/** A billing contact changed more recently than this cannot confirm. */
export const BILLING_CONTACT_DAYS = 30;
const DAY = 86_400_000;
/** Kept in the payload of a request that another active Company Admin confirmed; one without it names an admin or owner (lib/resetReview.ts). */
export const BY_COMPANY_ADMIN = { sponsorRole: "admin" } as const;
/** The checks in place of `MFA_CHECKS` (server) when a contact confirms. */
export const CONTACT_CHECKS = ["call-back", "contact", "id"];
export const NEEDS_CONTACT = "This company has no other active Company Admin to confirm the request. Choose the contact on record who confirmed it.";
export const HAS_SPONSOR = "This company has another active Company Admin. They confirm the request, not a contact on record.";
export const CONTACT_ENDED = "The contact's access to the company is suspended or ended, so they cannot confirm the request.";
export const SPONSOR_SINCE = "The company has another active Company Admin now, who confirms a reset.";
export const SPONSOR_GONE = "The company has no other active Company Admin now, and a Process Owner cannot confirm a reset: a contact on record does.";
export const CONFIRM_CALLED = "I called this contact on the phone number already in Selvara's records, not one given in this request.";
export const CONFIRM_OTHER = "This contact is not the person who is locked out.";

/** What the request keeps. `reference` and `recordDate`: the agreement or company record that names the contact. */
export interface Confirmation { kind: ContactKind; name: string; reference: string; recordDate: string }
export interface ConfirmationInput extends Partial<Confirmation> { calledOnRecord?: boolean; notThePerson?: boolean }
/** The billing contact on record. `since`: when it was last changed, or the latest time it can have been. */
export interface BillingOnRecord { name: string; email: string; since: number; left: boolean; /** Their access to the company is suspended. */ suspended?: boolean; reference: string }
export interface ConfirmationFacts { person: { name: string; email: string }; /** the two people at Selvara */ staff: string[]; /** The company's people whose access is suspended or ended. */ ended: string[]; billing: BillingOnRecord | null; now: number }

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
/** Also when a name is written family name first. */
const words = (x: string) => x.toLowerCase().split(/[\s.,]+/).filter(Boolean).sort().join(" ");
const same = (a: string, b: string) => isSamePerson(a, b) || (!!words(a) && words(a) === words(b));
/** Whether the contact is somebody whose access to the company is suspended or ended: the same name in full, in any order. */
export const contactEnded = (name: string, ended: readonly string[]) => !!words(name) && ended.some((x) => words(x) === words(name));
const isDay = (x: string) => /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(x)) && dayOf(Date.parse(x)) === x;
/** 28/12/2026, 02.03.2026, 12-28-2026: two numbers up to 31 and a year, not part of a longer run of digits. */
const WRITTEN_DAY = /(?<![\d./-])(?:0?[1-9]|[12]\d|3[01])([./-])(?:0?[1-9]|[12]\d|3[01])\1(?:19|20)\d{2}(?![./-]?\d)/g;
/** Whether a text looks as if it holds a phone number. Dates and references such as MSA-2026-0142 do not count. */
export function holdsPhone(text: string): boolean {
  const digits = (x: string) => x.replace(/\D/g, "").length; const runs = (x: string, re: RegExp) => (x.match(re) ?? []).some((m) => digits(m) >= 7);
  if (runs(text, /\+[\d\s().\-/]+/g)) return true;
  return runs(text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ").replace(WRITTEN_DAY, " ").replace(/[A-Za-z][A-Za-z0-9]*(?:[-/][A-Za-z0-9]+)+/g, " "), /\d[\d\s().\-/]+/g);
}
export const NO_PHONE = "Do not write a phone number here. Say only which record has it. A reference made only of digits needs its prefix, such as PO-4500012345.";
export const NO_CONTACT_NAME = "Leave the contact's name out here: this text is kept in the log, and the request already names them.";
/** Whether a text has the contact's name in full, also family name first. */
export const namesThem = (text: string, name: string) => { const w = (x: string) => ` ${(x.toLowerCase().match(/[\p{L}\p{N}'-]+/gu) ?? []).join(" ")} `; const n = w(name).trim(); if (!n) return false; const p = n.split(" "); return [n, [p.at(-1), ...p.slice(0, -1)].join(" ")].some((x) => w(text).includes(` ${x} `)); };
/** Why the reason for a decision cannot be kept, or null: it goes to the logs and to whoever asked, which name neither the contact nor their number. */
export function decisionReasonBlock(p: Record<string, unknown>, why: string): string | null {
  const c = keptConfirmation(p); return !c ? null : namesThem(why, c.name) ? NO_CONTACT_NAME : holdsPhone(why) ? NO_PHONE : null;
}
/** Why the billing contact cannot confirm, or null. */
export function billingBlock(b: BillingOnRecord | null, person: { name: string; email: string }, now: number): string | null {
  if (!b || !b.name.trim()) return "This company has no billing contact on record.";
  if (same(b.name, person.name) || sameMailbox(b.email, person.email)) return "The billing contact is the person who is locked out.";
  if (b.left) return "The billing contact is no longer a member of the company.";
  if (b.suspended) return "The billing contact's access to the company is suspended.";
  return now - b.since < BILLING_CONTACT_DAYS * DAY ? `The billing contact was changed, or may have been, in the last ${BILLING_CONTACT_DAYS} days.` : null;
}
/** What the request keeps, or why it is refused. The billing contact's name and record are read from the billing account, never typed. */
export function confirmationOf(i: ConfirmationInput | null | undefined, f: ConfirmationFacts): Confirmation | { error: string } {
  const no = (error: string) => ({ error });
  const kind = CONTACT_KINDS.find((k) => k === i?.kind); if (!i || !kind) return no(NEEDS_CONTACT);
  let c: Confirmation;
  if (kind === "billing") {
    const why = billingBlock(f.billing, f.person, f.now); if (why) return no(`${why} Choose another contact on record.`);
    c = { kind, name: f.billing!.name, reference: f.billing!.reference, recordDate: dayOf(f.billing!.since) };
  } else {
    c = { kind, name: String(i.name ?? "").trim().slice(0, 80), reference: String(i.reference ?? "").trim().slice(0, 120), recordDate: String(i.recordDate ?? "") };
    if (c.name.length < 2) return no("Enter the contact's name.");
    if (c.reference.length < 3) return no("Enter the reference of the agreement or company record that names this contact.");
    if (holdsPhone(c.name) || holdsPhone(c.reference)) return no(NO_PHONE);
    if (namesThem(c.reference, c.name)) return no(NO_CONTACT_NAME);
    if (!isDay(c.recordDate)) return no("Enter the date of that record.");
    if (c.recordDate >= dayOf(f.now)) return no("The record must be dated before this request.");
  }
  if (same(c.name, f.person.name)) return no("The contact cannot be the person who is locked out. Choose another contact on record.");
  if (f.staff.some((x) => same(x, c.name))) return no("The contact cannot be one of the two people at Selvara who handle this request.");
  if (contactEnded(c.name, f.ended)) return no(`${CONTACT_ENDED} Choose another contact on record.`);
  if (i.calledOnRecord !== true) return no("Confirm that you called the contact on the phone number on record.");
  if (i.notThePerson !== true) return no("Confirm that the contact is not the person who is locked out.");
  return c;
}
/** As kept in a request's payload; null in a request that a colleague confirmed, and in every older one. */
export function keptConfirmation(p: Record<string, unknown>): Confirmation | null {
  const c = p.confirmation as Partial<Confirmation> | undefined; const kind = CONTACT_KINDS.find((k) => k === c?.kind);
  return c && kind ? { kind, name: String(c.name ?? ""), reference: String(c.reference ?? ""), recordDate: String(c.recordDate ?? "") } : null;
}
/** The identity checks as the logs name them: the record is in Selvara's own log only, and the contact's name in none. `log`: Selvara's, the one of
 *  the company it was asked for, or the one of another company the person works in, which reads nothing about the first. */
export function checksText(c: Confirmation | null, log: "selvara" | "company" | "other" = "selvara"): string {
  if (!c) return "identity checks: call-back, sponsor, ID"; if (log === "other") return "identity checks: call-back, ID, a contact on record";
  return `identity checks: call-back, ID, and with no other admin the ${CONTACT_LABEL[c.kind].toLowerCase()}, called on the number on record${log === "company" ? "" : ` (record ${c.reference}, ${c.recordDate})`}`;
}
