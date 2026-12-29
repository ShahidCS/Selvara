/* The billing contact (owner decision 2026-12-29; SOD_MATRIX section 22). When their membership ends they stay the named contact and invoices
   still go to them; the company's admins and Billing admins are told, and a warning stands beside the contact until it is changed. A contact
   who was never a member, for example a finance mailbox, has no warning. Shared by the server and the demonstration. */
export const BILLING_CONTACT_LEFT = "No longer a member";
/** What to do, beside the contact: on the company's page, and in the Admin Console. */
export const BILLING_CONTACT_HELP = "Invoices still go to this address. To change the contact, contact the Selvara team.";
export const BILLING_CONTACT_HELP_ADMIN = "Invoices still go to this address. Ask the company for a new contact, then use Change account.";
export const billingContactLeftNotice = (name: string) => `${name.slice(0, 80)}, your company's billing contact, is no longer a member. Invoices still go to their address. To change the contact, contact the Selvara team.`;
export const billingContactLeftEntry = (name: string) => `${name}: no longer a member; still the billing contact until it is changed`;
export const sameMailbox = (a: string, b: string) => !!a.trim() && a.trim().toLowerCase() === b.trim().toLowerCase();
