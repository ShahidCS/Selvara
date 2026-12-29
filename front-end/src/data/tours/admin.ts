import type { Tours } from "./types";

/* Admin Console tours (platform super admins and support). Every page here is read-only until an elevated session starts, so most tours point
   at the elevation banner, which shows the current state and, for super admins, the "Elevate to make changes" button. Support never elevates.
   The demonstration and production screens differ in places: a step whose element is not on the page is skipped, so each build shows its own. */
const H1 = "main#content h1";
const ELEV = 'main#content .banner.info[role="status"]';
const KPIS = "main#content .kpi-strip";

export const TOURS: Tours = {
  customers: {
    version: 2,
    title: "Customers and usage",
    steps: [
      { target: H1, title: "Customer companies", body: "This page shows the customer companies on the platform. Platform staff can browse it; every change needs an elevated super admin." },
      { target: ELEV, title: "Read-only until you elevate", body: "This banner shows whether you can make changes. Super admins start an elevated session with Elevate to make changes; support accounts browse only." },
      { target: '[data-tour="customers-search"]', title: "Find a customer", body: "Type a name, customer ID or billing email and pick a match. Nothing is shown until you select a customer." },
      { target: '[data-tour="customers-tabs"]', title: "Profile tabs", body: "Switch between the overview, plan and modules, users and the usage breakdown. Each usage figure is measured against its own plan limit." },
      { target: '[data-tour="customers-onboard"]', title: "Onboard a customer", body: "Opens the onboarding form for a new customer. It stays disabled until you have an elevated session." },
      { target: '[data-tour="customers-views"]', title: "Companies, requests, closures", body: "Companies lists each company with member, admin and open invitation counts, never member names. Requests holds the changes waiting for a second super admin. Closures shows companies in their 30-day export window." },
      { target: '[data-tour="customers-create"]', title: "Request a new company", body: "Enter the company name, its code and the first admin's work email. Nothing is created until a second elevated super admin approves it under Requests; then Email first admin sends the invitation." },
      { target: '[data-tour="customers-row-actions"]', title: "Act on a company", body: "From a company's row: suspend, reactivate or close it, or invite a first admin when an active company has none. Each is a request with a reason that a second elevated super admin approves." },
      { target: '[data-tour="customers-views"]', title: "Read-only support sessions", body: "Support access opens a read-only session where a company's admin gave a grant: reason, ticket, 60 minutes at most. It shows members, the sign-in setting and the audit log, never workspace records." },
    ],
  },
  billing: {
    version: 2,
    title: "Billing",
    steps: [
      { target: H1, title: "Customer billing", body: "Billing accounts, invoices and payments for each customer company. Amounts are drafts for finance review." },
      { target: ELEV, title: "Read-only until you elevate", body: "Every billing change needs an elevated session, a reason and a ticket. Until then the buttons on this page stay disabled." },
      { target: KPIS, title: "Billing at a glance", body: "The tiles sum up the accounts and invoices, and what still needs attention. A past-due count means an invoice is unpaid and needs follow-up." },
      { target: '[data-tour="billing-table"]', title: "Open a customer", body: "Search the list and open a customer to see its plan, contact, currency, tax, balance and invoices." },
      { target: '[data-tour="billing-views"]', title: "Invoices, ledger, prices", body: "Switch to invoices, the ledger of payments and credits, plan requests from company admins, the price list of plans and paid add-ons, or Requests waiting for a second super admin." },
      { target: '[data-tour="billing-addons"]', title: "Paid add-ons", body: "An elevated super admin turns an add-on, such as custom vendor questions, on or off here with a reason and a ticket. It needs a price on the price list and is billed from the next invoice." },
      { target: '[data-tour="billing-issue"]', title: "Issue invoices", body: "Invoices each account's periods that have started, with the rate and tax locked in. Refresh the exchange rates first: reference values are never used. Suspended or closing companies are not invoiced." },
      { title: "A second super admin approves", body: "Credits, refunds and manual paid marks above USD 1,000, and every write-off, void and price change, need a second elevated super admin. Nobody approves their own request." },
    ],
  },
  rates: {
    version: 1,
    title: "Exchange rates and tax",
    steps: [
      { target: H1, title: "Rates used on invoices", body: "Exchange rates per 1 USD and tax by country. Tax rates are reference values: finance confirms them before they are used." },
      { target: ELEV, title: "Read-only until you elevate", body: "Refreshing, releasing, rejecting and editing rates need an elevated session. Support accounts browse only." },
      { target: KPIS, title: "Held rates first", body: "Held for review counts rates that moved more than 3 %, where the two feeds disagree by more than 1 %, or older than 48 hours." },
      { target: '[data-tour="rates-table"]', title: "Rates and tax by country", body: "Search by country or currency and filter by region or status. Elevated super admins release or reject a held rate, or change a rate or tax rule, from its row." },
      { target: '[data-tour="rates-refresh"]', title: "Refresh rates", body: "Reads two public feeds and compares them. A rate that fails the checks is held for you to release or reject." },
      { title: "Four-eyes on rates", body: "Releasing a held rate and every override need a second super admin. Rejecting a held rate keeps the rate in force. The rate on the issue date is locked into each invoice." },
    ],
  },
  mfa: {
    version: 2,
    title: "MFA resets",
    steps: [
      { target: H1, title: "Reset a lost second factor", body: "Reset multi-factor authentication for a customer's admin who lost their authenticator. Each reset needs identity checks and a second approver." },
      { target: ELEV, title: "Elevation for super admins", body: "Super admins elevate before they raise or decide a reset. Support can raise a request but never approve one." },
      { target: '[data-tour="mfa-admins"]', title: "Request a reset", body: "Find the admin and request a reset from their row. Confirm all three identity checks, pick a reason, add a ticket and name the second approver." },
      { title: "The named approver decides", body: "Only the named platform super admin approves or rejects a reset, never the requester or the person being reset. The requester can withdraw it. A request expires after 24 hours." },
      { title: "What a reset does", body: "Nothing changes until approval. Then the person's authenticators, recovery codes and passkeys are removed, their sessions end and they enrol again at their next sign-in. They are told." },
      { target: '[data-tour="mfa-views"], [data-tour="mfa-history"]', title: "Requests and history", body: "Open requests wait for the named approver. Decided, withdrawn and expired resets stay in the history." },
      { target: '[data-tour="mfa-log"]', title: "Check the audit trail", body: "Every request and decision is recorded. Open Audit Logs to review them." },
    ],
  },
  adminlog: {
    version: 2,
    title: "Audit Logs",
    steps: [
      { target: H1, title: "What administrators did", body: "An append-only record of platform administrator actions: staff sign-ins, elevations, requests and decisions. Entries are never edited or deleted. Each company's own log stays in its workspace." },
      { target: KPIS, title: "Log at a glance", body: "Shows the number of entries, whether the hash chain is intact, the tenants touched and the latest event." },
      { target: '[data-tour="adminlog-table"]', title: "Search the log", body: "Search by actor, action or object and use the filters to narrow the list." },
      { target: '[data-tour="adminlog-chain"]', title: "Chain check", body: "Each entry hashes the one before it. A broken chain means an entry was changed or removed after it was written." },
      { target: '[data-tour="adminlog-checkpoints"]', title: "Signed checkpoints", body: "Once a day the head of every audit chain is signed with a key kept outside the database. List and verify the checkpoints here, or check an earlier export against the log." },
      { target: '[data-tour="adminlog-views"]', title: "RoPA, evidence and exports", body: "The RoPA register maps entries to GDPR Article 30 activities, the evidence package is built for auditors, and Export requests is where exports are decided and approved files downloaded." },
      { target: '[data-tour="adminlog-export"]', title: "Ask for an export", body: "Ask to export the log, the RoPA register or an evidence package, with a reason. A second elevated super admin approves it; you then download it once, within 24 hours, under Export requests." },
    ],
  },
  elevation: {
    version: 2,
    title: "Elevated access",
    steps: [
      { target: H1, title: "Elevate before you change", body: "Admin Console pages are read-only until you start an elevated session. It is time-boxed, one at a time, and recorded with its reason and ticket." },
      { target: ELEV, title: "Your current state", body: "Shows whether this session is elevated. Without an elevation, changes across the console stay disabled and the services refuse them." },
      { target: '[data-tour="elevation-request"]', title: "Request elevation", body: "Super admins give a reason of at least 15 characters, a ticket such as SEC-1234 and a duration of 60 minutes at most, then confirm with their passkey or security key. Support cannot elevate." },
      { target: '[data-tour="elevation-grants"]', title: "Customer support grants", body: "Customers give these read-only, expiring grants. An elevation never opens a customer's workspace; a support session on a grant reads members, sign-in setting and audit log only. This list is read-only." },
      { title: "End it when done", body: "End the elevation as soon as your change is made, with End in the top bar. It also ends on its own at the time shown." },
    ],
  },
  security: {
    version: 2,
    title: "Platform security",
    steps: [
      { target: H1, title: "Sign-in blocks and security work", body: "Blocked sign-in addresses and the platform's security rules. Where shown, this page also holds account erasures, the retention purge and content blocked by the security policy." },
      { target: ELEV, title: "Read-only until you elevate", body: "Lifting a block, and acting on an erasure or the purge, needs an elevated session. Support accounts can see this page but change nothing." },
      { target: '[data-tour="security-blocks"]', title: "Blocked sign-in addresses", body: "Addresses blocked after repeated failed sign-ins. Every block ends on its own; only an elevated super admin can lift one early, with a reason." },
      { target: '[data-tour="security-erasures"]', title: "Account erasures", body: "An elevated super admin asks to erase an account with a reason and a ticket; a second one approves. The account is blocked at once and can be erased after 14 days, unless cancelled." },
      { target: '[data-tour="security-purge"]', title: "Retention purge", body: "A daily job deletes records past their retention period and skips legal holds. It only reports at first; switching deletion on needs a second elevated super admin. Switching it off is immediate." },
      { target: '[data-tour="security-csp"]', title: "Blocked by the security policy", body: "What the site's content security policy stopped in browsers, kept 30 days without people or addresses. A new entry can mean an injection attempt or a release that needs fixing." },
      { target: '[data-tour="security-rules"]', title: "Security rules", body: "The password, authentication and privileged-access rules for every tenant and for this console. They are read-only; rules marked Planned are not in place yet." },
      { title: "Actions are recorded", body: "Each lifted block and each erasure or purge change is recorded in the platform audit log with its reason. Review it under Audit Logs." },
    ],
  },
};
