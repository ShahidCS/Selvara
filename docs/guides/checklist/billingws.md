# Billing & Invoices, workspace view (Phase 3)

> **Wave E update.** The overview has a KPI strip and the invoices are a data table. Change plan (`/ws/billingws/plan`) and update payment method (`/ws/billingws/payment`) are pages; the payment page still keeps display values only.

| Source feature | Source lines | React file | Status | Notes |
|---|---|---|---|---|
| Seeds (`SUBSCRIPTION`, `PLANS`, `PLAN_MODULES`) | 3698-3701, 3779-3784 | `src/data/billingWsSeed.json`, `src/data/plans.json`, `services/billing.ts` | Done | the real company name replaced with "Example Co Ltd" |
| KPIs (Plan, Seats n/N + % with bad tone >= 90%, Next bill, Invoices) | 3705 | `BillingWsModule.tsx` | Done | "All paid" is static text |
| Usage meters (rounded %, capped at 100, red >= 90%) | 3702, 3707 | `BillingWsModule.tsx` (`Meter`) | Done | Added `role=progressbar` + aria values |
| Subscription card (plan, cycle, renews), Compare & change plan | 3709-3710 | `BillingWsModule.tsx`, `billingws/BillingForms.tsx` (`PlanForm`) | Done | Header "Manage plan" opens the same modal |
| Change plan (radio cards, price/mo, seats, modules, "Current" chip, seat limit + amount update, wsLog `billing.plan.changed`) | 3722-3725 | `BillingForms.tsx`, `services/billing.ts` | Done | Pick checked against `PLANS`; same plan = just closes |
| Payment method card and Update payment method modal (brand, last 4 digits only, expiry, billed to; blanks keep old value) | 3711-3713, 3720-3721 | `BillingForms.tsx` (`PaymentForm`), `services/billing.ts` | Done | wsLog `billing.payment.updated` (brand + last4) |
| Invoices table + Download (text file, wsLog `invoice.downloaded`) | 3716, 3719 | `BillingWsModule.tsx`, `services/billing.ts` (`invoiceText`) | Done | File name through `safeFileName`; toast "Download not available in this view" if blocked |

## Open questions
1. Downgrading below `seatsUsed` is allowed (e.g. Starter 5 seats while 24 used): seat KPI shows > 100% and the meter caps at 100%. Source behaviour; the help text only says downgrades "may require reducing seats".
2. Plan change is immediate in the UI although the copy says it takes effect next billing cycle.
3. The source applies no gate on payment/plan changes; `billingCanManage` (= module access) was added, read-only otherwise.
4. Expiry is free text (no MM / YY validation); "Do not enter a real card number" is the only guard.
5. `PLANS` is duplicated knowledge with the platform Billing module (admin space); if that module extracts the same data it should share `src/data/plans.json`.
6. Invoice KPI says "All paid" even if a status were different.

## Security notes
UI gate only. The real API must authorize plan/payment changes (billing admin), tokenise cards with the payment provider's hosted fields (this UI only edits display values: brand, last 4, expiry, name and must never collect PAN/CVC; PCI scope), compute prices and seat limits server-side, and generate/serve invoices itself (the text invoice here is a synthetic sample). Amounts and text render as React text; the download name is sanitised.

**Batch 4 follow-ups (owner-approved)**: paying an invoice on the provider's page is refused while the company is suspended or closing ("Billing has stopped for this company", audited `invoice.payment_refused`); issued invoices stay readable.

**Phase 3c-1b**: the invoices table has the toolbar Export (invoice, issued, period, due, currency, total, still due, status; amounts as decimals). Company admins only (no other role opens the module); the server builds the file from the module's own list, asks for a fresh code from the authenticator app or a passkey first (on by default; Team & Rules › Export permissions › Step-up before export), keeps credential-named columns and secret-looking values out, and records `data.exported` (category Security).

**Phase 3c-1c**: an export whose cells hold a value that looks like a secret is refused with how many values and where (column and record id, never the values) and goes to a company admin's review (Team & Rules › Export permissions › Flagged exports: allow once, refuse, block the person or the company); a credential-named column is still left empty. A list longer than the store's 5,000 records warns that the file stopped there.

**Billing admin (owner decision 2026-12-06, migration 0033; CONTROLS ACC-38, SOD_MATRIX section 22)**: a company role, `billing`, opens this module, My Work, the Help centre and their own account, and lands here. It does what a Company Admin does here (the account, invoices and payments; ask for another plan; pay an open invoice on the provider's page), on the server (`server/ws/billingws.ts` `BILLING_ROLES`) and in the database (`company_billing_request` accepts an active Billing admin of the session's company). It cannot export the invoice table (export permissions cannot name the role). Every other company role is still refused, and the demonstration's plan and payment-method changes now refuse them in the service too (`services/billing.ts` `BILLING_ONLY`). Demonstration persona: Robin Vale (`robin.vale@demo.selvara.test`).

**Billing contact who left (owner decision 2026-12-29; SOD_MATRIX section 22)**: when the billing contact's membership ends (offboarding, the identity provider, an External Auditor membership that ran out), they stay the named contact and invoices still go to them. The Company Admins and Billing admins get a notice at once, `billing.contact.left` is recorded, and "No longer a member" (icon and words) shows beside the contact here and in the Admin Console account until the contact is changed. It stays when the person's account is erased or a later request of theirs to join is declined. A finance mailbox that never was a member has no warning (`lib/billingContact.ts`, `server/billingContact.ts`; scheduler job 28 for one that could not be told then).
