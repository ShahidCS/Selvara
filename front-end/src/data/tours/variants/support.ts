import type { TourVariant } from "../types";

/* Tour variants for the `support` role group, by module. A module left out here shows the general tour to this group.
   Platform Support browses the Admin Console and never elevates: it cannot change companies, billing, rates or security settings, and it never
   approves a request. It may open read-only support sessions on a company's grant, answer support questions, ask for admin MFA resets and
   ask for audit log exports (docs/guides/workflows/admin-*.md, server/admin.ts, server/admin8.ts, server/support.ts, server/helpdesk.ts).
   A step whose element is not on the page is skipped, so the demonstration and production builds each show their own steps. */
const H1 = "main#content h1";
const ELEV = 'main#content .banner.info[role="status"]';
const KPIS = "main#content .kpi-strip";

export const VARIANTS: Record<string, TourVariant> = {
  customers: {
    version: 1,
    steps: [
      { target: H1, title: "Customer companies", body: "This page shows the customer companies on the platform. You can browse it; creating, suspending, reactivating or closing a company is done by elevated super admins." },
      { target: ELEV, title: "Read-only for your role", body: "This banner says what your account does here. Support cannot elevate, so the change buttons on this page stay disabled. Ask a platform super admin when a company needs a change." },
      { target: '[data-tour="customers-search"]', title: "Find a customer", body: "Type a name, customer ID or billing email and pick a match. Nothing is shown until you select a customer." },
      { target: '[data-tour="customers-tabs"]', title: "Profile tabs", body: "Switch between the overview, plan and modules, users and the usage breakdown. You can read every tab; its buttons stay disabled for your role." },
      { target: '[data-tour="customers-views"]', title: "Companies, requests, closures", body: "Companies lists each company with member, admin and open invitation counts, never member names. Requests and Closures show what super admins asked for. You can read them but not approve or reject." },
      { target: '[data-tour="customers-views"]', title: "Open a support session", body: "Under Support access, open a read-only session on a company whose admin gave a grant. Give a reason of at least 15 characters and a ticket, and pick 15, 30 or 60 minutes. It never outlasts the grant." },
      { target: '[data-tour="customers-views"]', title: "What a session shows", body: "A session shows the company's members, sign-in setting and audit log, never its workspace records. The company sees your name, reason, ticket and every view in its own log. You can hold one session at a time." },
      { title: "Answer support questions", body: "Support questions holds what companies asked from their Help centre. You answer, close or reopen a question without elevation, and the asker is told. Never ask for passwords, codes or customer data." },
    ],
  },
  billing: {
    version: 1,
    steps: [
      { target: H1, title: "Customer billing", body: "Billing accounts, invoices and payments for each customer company. You can read them all. Amounts are drafts for finance review." },
      { target: ELEV, title: "Read-only for your role", body: "Support cannot elevate, so every billing button on this page stays disabled for you. Accounts, invoices, credits, refunds and add-ons are changed by elevated super admins." },
      { target: KPIS, title: "Billing at a glance", body: "The tiles sum up the accounts and invoices, and what still needs attention. A past-due count means an invoice is unpaid and needs follow-up." },
      { target: '[data-tour="billing-table"]', title: "Open a customer", body: "Search the list and open a customer to see its plan, contact, currency, tax, balance and invoices. You can download an invoice to answer a customer's question about it." },
      { target: '[data-tour="billing-views"]', title: "Invoices, ledger, prices", body: "Switch to invoices, the ledger of payments and credits, plan requests from company admins, the price list or Requests. You can read each view; super admins act on plan requests and decide Requests." },
      { title: "Changes go to a super admin", body: "Credits, refunds and manual paid marks above USD 1,000, and every write-off, void and price change, need two elevated super admins. When a customer asks for one, ask a platform super admin." },
    ],
  },
  rates: {
    version: 1,
    steps: [
      { target: H1, title: "Rates used on invoices", body: "Exchange rates per 1 USD and tax by country. Tax rates are reference values: finance confirms them before they are used." },
      { target: ELEV, title: "Read-only for your role", body: "Support cannot elevate. Refreshing, releasing, rejecting and editing rates are done by elevated super admins; you see the results here." },
      { target: KPIS, title: "Held rates first", body: "Held for review counts rates that moved more than 3 %, where the two feeds disagree by more than 1 %, or older than 48 hours." },
      { target: '[data-tour="rates-table"]', title: "Rates and tax by country", body: "Search by country or currency and filter by region or status. You cannot change a row: super admins release or reject a held rate and change a rate or tax rule." },
      { title: "Rates on invoices", body: "The rate in force on an invoice's issue date is locked into that invoice. Releasing a held rate needs two super admins; rejecting it keeps the earlier rate in force." },
    ],
  },
  mfa: {
    version: 1,
    steps: [
      { target: H1, title: "Reset a lost second factor", body: "Reset multi-factor authentication for a customer's admin or owner who lost their authenticator. You can ask for a reset; a named platform super admin decides it." },
      { target: '[data-tour="mfa-admins"]', title: "Request a reset", body: "Find the admin and request a reset from their row. You need no elevation. Confirm all three identity checks, pick a reason, describe what you verified, add a ticket and name the super admin who approves." },
      { title: "The three identity checks", body: "Call the person back on the phone number the company already has on record, have another Company Admin of the same company confirm (or a contact on record when there is none), and check an ID without keeping a copy." },
      { title: "You never approve", body: "Only the named platform super admin approves or rejects a reset, never you or the person being reset. Nothing changes until approval. A request expires after 24 hours." },
      { title: "What a reset does", body: "On approval the person's authenticators, recovery codes and passkeys are removed, their sessions end and they enrol again at their next sign-in. They and their company's audit log are told." },
      { target: '[data-tour="mfa-views"]', title: "Requests and history", body: "Requests shows open resets waiting for the named approver; you can withdraw your own while it is pending. Decided, withdrawn and expired resets stay in History." },
      { target: '[data-tour="mfa-history"]', title: "Reset history", body: "Decided, withdrawn and expired resets stay here, with who asked, the ticket and who decided." },
      { target: '[data-tour="mfa-log"]', title: "Check the audit trail", body: "Every request and decision is recorded. Open Audit Logs to review them." },
    ],
  },
  adminlog: {
    version: 1,
    steps: [
      { target: H1, title: "What administrators did", body: "An append-only record of platform administrator actions: staff sign-ins, elevations, requests and decisions. Entries are never edited or deleted. Each company's own log stays in its workspace." },
      { target: KPIS, title: "Log at a glance", body: "Shows the number of entries, whether the hash chain is intact, the tenants touched and the latest event." },
      { target: '[data-tour="adminlog-table"]', title: "Search the log", body: "Search by actor, action or object and use the filters to narrow the list." },
      { target: '[data-tour="adminlog-chain"]', title: "Chain check", body: "Each entry hashes the one before it. A broken chain means an entry was changed or removed after it was written." },
      { target: '[data-tour="adminlog-checkpoints"]', title: "Signed checkpoints", body: "Once a day the head of every audit chain is signed with a key kept outside the database. You can list, download and verify the checkpoints here, or check an earlier export against the log." },
      { target: '[data-tour="adminlog-views"]', title: "RoPA, evidence and exports", body: "The RoPA register maps entries to GDPR Article 30 activities and the evidence package is built for auditors. Under Export requests you follow and download your own exports; you never approve or reject one." },
      { target: '[data-tour="adminlog-export"]', title: "Ask for an export", body: "Ask to export the log, the RoPA register or an evidence package, with a reason. You need no elevation. A second elevated super admin approves it; you then download it once, within 24 hours." },
    ],
  },
  security: {
    version: 1,
    steps: [
      { target: H1, title: "Sign-in blocks and security work", body: "Blocked sign-in addresses and the platform's security rules. Where shown, this page also holds account erasures, the retention purge and content blocked by the security policy." },
      { target: ELEV, title: "Read-only for your role", body: "You can see everything on this page but change nothing. Lifting a block, acting on an erasure and switching the retention purge are done by elevated super admins." },
      { target: '[data-tour="security-blocks"]', title: "Blocked sign-in addresses", body: "Addresses blocked after repeated failed sign-ins. Every block ends on its own, after 24 hours at most. Only an elevated super admin can lift one early, with a reason." },
      { target: '[data-tour="security-erasures"]', title: "Account erasures", body: "Erasures that super admins asked for, with their state. The account is blocked at once and can be erased after 14 days, unless cancelled. You cannot ask for, cancel or complete an erasure." },
      { target: '[data-tour="security-purge"]', title: "Retention purge", body: "A daily job deletes records past their retention period and skips legal holds. You can read its reports; switching deletion on or off is for super admins." },
      { target: '[data-tour="security-csp"]', title: "Blocked by the security policy", body: "What the site's content security policy stopped in browsers, kept 30 days without people or addresses. A new entry can mean an injection attempt or a release that needs fixing." },
      { target: '[data-tour="security-rules"]', title: "Security rules", body: "The password, authentication and privileged-access rules for every tenant and for this console. They are read-only; rules marked Planned are not in place yet." },
      { title: "Actions are recorded", body: "Each lifted block and each erasure or purge change is recorded in the platform audit log with its reason. You can review it under Audit Logs." },
    ],
  },
};
