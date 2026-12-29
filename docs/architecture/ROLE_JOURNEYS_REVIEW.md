# Role journeys review: realistic workflows, gaps, UX and QA (v0.4.x, 16 December 2026)

> Draft for review. This document describes the code as built and requires technical, security, compliance and management review before it is relied on. Regulatory references are indicative and must be checked by qualified compliance or legal staff. All data shown is synthetic.

This review covers every persona in `front-end/src/data/roles.json`. For each role it compares:

- how the role's work runs in a mature GRC product (Vanta, Drata, OneTrust, AuditBoard, LogicGate, SafeBase, Whistic) and in a regulated bank's three-lines model;
- what Selvara implements today, checked in `front-end/src/server` (production, `NEXT_PUBLIC_API_MODE=http`) and in the demo build.

It then lists the gaps, a UI/UX critique, Given/When/Then QA cases and open questions.

It builds on [UI_REVIEW.md](UI_REVIEW.md), [UI_REVIEW_2.md](UI_REVIEW_2.md), [SOD_MATRIX.md](../security/SOD_MATRIX.md), the [module workflows](../guides/workflows/README.md) and the [RBAC gap report](../rbac-gap-report.md). Findings already recorded and fixed there are not repeated.

**Decisions taken after this review (2026-12-18)** are in [section 13](#13-owner-decisions-2026-12-18-and-resulting-design).

**Owner decisions that framed this review (2026-12-16):**
- The target market is both mid-market SaaS and regulated financial institutions, **tiered by plan**.
- The persona set may be changed (see section 9).

**Status key:**
- **Built / Built-S:** enforced in `front-end/src/server`.
- **Partial:** part of the step exists.
- **Missing:** the step does not exist.
- **Demo-only:** works only on synthetic in-browser data.

**Gap ID prefixes:**
- P = platform
- G = company admin / billing
- O = owner / analyst
- M = member / auditor
- E = external roles
- X = cross-cutting

## 1. Summary

Selvara's controls are unusually strong in the places a bank's internal audit looks first: segregation of duties, four-eyes, read-before-acknowledge, tenant and engagement scoping, passkey elevation, and a hash-chained audit log. The gaps are mostly **missing workflow time**, **missing role separation** and **demo/production drift**:

1. **Two critical blockers.**
   - **G1:** a company created with one admin can never add a second admin, owner or billing admin, or connect an integration (verified in code).
   - **X1:** nothing in the product runs on a schedule (control tests, risk reviews, policy reviews, issue SLAs, evidence expiry, reminders), so "operating effectiveness over a period" cannot be shown.
2. **The role model is too coarse for the regulated tier.**
   - `admin` is `"ws": "*"`.
   - `owner` bundles control, policy, risk, access approval and offboarding.
   - `analyst` (second line) can accept risk but cannot open Vendors or Audits.
   - Section 9 proposes a split, with presets for the standard tier.
3. **The auditor journey is only partly real.** Scoping and time-boxing are strong. But there is no observation period, the control-testing tab is demo-only, there is no sampling, and the auditor cannot comment on or reject evidence. In the demo the auditor has no engagement and sees nothing.
4. **External access never expires and is not watermarked.** This covers Trust Center grants, auditor membership and access grants. The NDA record is also thin.
5. **Homes do not answer "what do I need to do today?"** for owners, analysts, super admins and support. Several navigation dead ends exist.

### 1.1 Top 15 actions, in priority order

| # | Action | Closes | Effort |
|---|---|---|---|
| 1 | Company Owner role and platform-assisted approval of privileged invites while the company has one approver (decided, section 13.1); e2e test with a one-admin tenant | G1 | S-M |
| 2 | Scheduler: test frequency and next-due date, risk review cadence, policy review task, evidence validity, issue SLA from severity; schedule `cron/reminders` | X1, O1, O5, O9, O11, O13 | L |
| 3 | Approver notifications (in-app and email) and reminders before four-eyes requests expire | X2, P3, G8 | M |
| 4 | Bind platform elevation to the session; deputy alert on elevation | P1, P2 | S-M |
| 5 | Expiry on every external grant: Trust Center documents, auditor membership, access grants | X3, E3, M4, M11 | M |
| 6 | Manual test Pass requires an evidence link, a reviewer ≠ tester, and the population and sample | O2, M2 | M |
| 7 | Audit engagement: observation period and type; auditor comment / Sufficient / Insufficient on evidence; server-side control test records | M1, M2, M3 | L |
| 8 | Risk: appetite matrix per category, acceptance requires an Approved review, four-eyes at Medium and above, Risk Committee route; remove analyst acceptance | O3, O6, O16 | M |
| 9 | Role split and toxic-combination check for the regulated tier (section 9) | G2, O15 | L |
| 10 | Watermark gated and auditor downloads; versioned NDA record; auditor export off by default | E1, E2, M13 | M |
| 11 | Mandatory malware scanning before vendor uploads go live | E5 | S |
| 12 | Close the demo/production drift: seed an auditor engagement, align persona seed data, make `vendor`/`viewer` account-less, build or remove entitlements and the plan-impact summary | X4, P12, G12, UI 8.1 | M |
| 13 | Role-aware homes; fix the breadcrumb dead end; sidebar items as links; auto-retry on reconnect | UI 8.1-8.3 | M |
| 14 | SSO (SAML/OIDC) and SCIM | G3 | L |
| 15 | Member: training and incident reporting (or LMS integration), questionnaires limited to assignees, Member Overview reduced to a personal home | M5, M8, M9 | M |

Effort: S = days, M = 1-2 weeks, L = several weeks. These are rough estimates for planning, not commitments.

### 1.2 Personas reviewed

| Persona id | Name | Space | Modules | Home |
|---|---|---|---|---|
| `super`, `super2` | Platform Super Admin | admin | all admin | `/admin/customers` |
| `support` | Platform Support | admin | customers, billing, rates, mfa, adminlog, security | `/admin/customers` |
| `admin`, `admin2` | Company Admin | ws | all ws | `/ws/overview` |
| `owner`, `owner2` | Control, Policy and Risk Owner | ws | 20 modules | `/ws/overview` |
| `analyst` | Risk Analyst | ws | overview, work, risk, issues, controls, evidence | `/ws/overview` |
| `employee` | Member | ws | overview, work, policies, access, questionnaires | `/ws/work` |
| `auditor` | External Auditor | ws | overview, audits, controls, evidence, policies, frameworks, appsec | `/ws/overview` |
| `billing` | Billing admin | ws | billingws, work | `/ws/billingws` |
| `vendor` | Vendor Contact | ws (demo) / account-less visitor (production) | questionnaires, trust | `/ws/questionnaires` |
| `viewer` | Trust Center Visitor | ws (demo) / account-less visitor (production) | trust | `/ws/trust` |

## 2. Cross-cutting findings (apply to several roles)

Most gaps come from seven missing platform capabilities. Fixing these once closes gaps in many roles at the same time.

| # | Theme | Where it shows up | Severity |
|---|---|---|---|
| X1 | **No time or recurrence engine.** Controls are tested "On demand" with no frequency. Risks have no review cadence. Policy reviews create no task. Issues have no SLA from severity. Evidence never expires. Vendor reassessment is not sent automatically. The reminder cron `cron/reminders` exists but is not scheduled in `vercel.json` (decision D9). Connectors sync only when an admin opens Integrations. | Owner, Analyst, Admin, Vendor, Auditor | **Critical**: a GRC product is judged on "is it operating over the period" |
| X2 | **Notifications are mostly in-app and often missing.** Platform four-eyes requests do not notify the approver. Exceptions notify nobody. Finding notices go only to the engagement creator. There is no email digest, no reminder before an approval expires, and no escalation. | All approvers | High |
| X3 | **Access does not expire.** Trust Center grants have no expiry. Auditor membership outlives the engagement. Access grants have no end date. Platform elevation is not tied to the session. | Viewer, Auditor, Member, Super | High |
| X4 | **The demo and production behave differently.** The demo shows things that do not happen in production: module entitlements and seat meters, the Control testing tab (no server writes it), automation rules, the auditor grant without picker or end date, the board pack, the plan-downgrade impact, and `vendor`/`viewer` as workspace members. Sales demos therefore promise behaviour production does not deliver, and production loses UX the demo has. | All | High |
| X5 | **Continuity and bootstrap deadlocks.** A company with one admin can never add a second admin, owner or billing admin, or connect an integration (G1). Losing one of the two super admins freezes all platform four-eyes (P5). | Admin, Super | **Critical** |
| X6 | **No protection for documents after they leave the system.** No watermark on Trust Center NDA documents or on auditor downloads. Auditor table export is on by default. The NDA record is thin. | Viewer, Auditor | High |
| X7 | **Weak evidence and test integrity.** A manual test Pass needs only a note. Accepted evidence is replaced in place. Evidence has no validity date. The audit has no observation period. | Owner, Analyst, Auditor | High |

What is already strong, and should be kept:
- **SoD and four-eyes.** Self-approval is refused consistently, in the service layer, again on the server, and in the database (`approval_vote_guard`).
- **Read before acknowledging.** A policy must be read before it can be acknowledged, and this is enforced on the server.
- **Auditor scoping.** The auditor sees only their engagement (`auditorScope`, with an e2e test).
- **Vendor portal access.** It is scoped to one tenant by token, with OTP and TOTP. No cross-tenant path was found.
- **Audit log integrity.** The log is a hash chain with signed checkpoints.
- **Platform elevation.** It is passkey-based and time-boxed, with a countdown that keeps open forms.

These match what a bank's internal audit expects, and they are better than many commercial tools.
## 3. Platform Super Admin (`super`, `super2`) and Platform Support (`support`)

Personas: `super`/`super2` hold `"admin": "*"`; `support` holds admin customers, billing, rates, mfa, adminlog, security. Neither has workspace access. Server enforcement verified in `front-end/src/server/admin.ts`, `admin8.ts`, `support.ts`, `helpdesk.ts`, `platform.ts`, `core.ts`: `staff()` refuses non-platform sessions (`admin.ts:57`), `elevated()` refuses anyone but a super admin with a live elevation (`admin.ts:63-66`), and four-eyes is enforced by the server and a database vote guard (SOD_MATRIX §16). Server routes match the service rules.

### 3.1 Realistic journeys and current state

| Journey | Realistic steps (Vanta / Drata / OneTrust operations side) | Selvara today |
|---|---|---|
| A. Just-in-time elevation (break-glass) | Request with reason, ticket, duration and **scope** (tenant or action) → phishing-resistant step-up → deputy / SecOps alerted → visible countdown → auto-expiry → monthly independent review of elevations | **Built:** passkey with user verification, single-use 2-minute challenge, reason ≥ 15 chars, ticket pattern, ≤ 60 min (`admin.ts:83-110`); countdown chip with 5-min warning that keeps open forms (`ElevationChip.tsx`); auto-expiry. **Missing:** scope (one elevation unlocks every admin change), deputy alert (GAP-085 open), in-app review record. |
| B. Tenant provisioning | Request company → second super approves → first admin invited → plan, entitlements, data residency, SSO, contract term | **Built:** request, four-eyes approval, 72 h invite and re-invite (GAP-078). **Partial:** plan and add-ons via Billing (`admin8.ts:537-539`). **Demo-only:** module entitlements, usage meters, seat checks. **Missing:** residency, contract term, staff-assisted SSO. |
| C. Plan / entitlement change | Tenant requests → platform approves → entitlements change | **Built:** request accept/decline; price-list changes are four-eyes. **Demo-only:** per-module toggles. |
| D. Suspend, reactivate, close | Four-eyes → customer notified with contractual notice → export window → purge → deletion certificate | **Built:** four-eyes suspend/reactivate/close, 30-day export window, purge job. **Missing:** email notice to tenant admins (banner and audit entry only), deletion certificate. |
| E. Data subject requests | Access, portability and erasure with identity check and clock | **Built:** four-eyes erasure with 14-day grace. **Missing:** access / portability (DSAR export). |
| F. Platform audit log | Tamper-evident log, controlled export | **Built:** SHA-256 hash chain, paged view, four-eyes export with one-time download, signed daily checkpoints (production), RoPA register. |
| G. Incident communications | Incident record, notification clock (GDPR 72 h, DORA), tenant broadcast, status page | **Missing** entirely. |
| H. Platform staff lifecycle | Joiner/mover/leaver for staff, quarterly recertification, passkey recovery with deputy | **Missing** in the app; staff are added by SQL (`docs/guides/SUPABASE.md` §5). No super admin passkey recovery (`mfaRequest` covers company admins/owners only, `admin8.ts:431`). |
| I. Support help desk | Ticket → assignment, priority, SLA clock → internal notes → reply → close / CSAT | **Built:** ask, answer, follow-up, close, reopen (`helpdesk.ts:205`). **Missing:** assignee, priority, SLA, internal notes, attachments, canned replies. **Partial:** inbox email only if `SUPPORT_INBOX_EMAIL` is set. |
| J. Consented support access | Customer grants time-boxed access → support opens session with reason and step-up → every view logged in the customer's log | **Built:** admin grants ≤ 8 h, revocable; support opens read-only session with reason and ticket ≤ 60 min (`support.ts:243-251`); views logged in the customer's log; workspace records refused (GAP-015, by design). **Missing:** passkey step-up to open the session. |
| K. Admin MFA reset | Identity proofing with evidence → named second approver → factors and sessions revoked | **Built:** three checks, ticket, named second super, revocation (`admin8.ts:423-448`). **Partial:** checks are self-attested checkboxes; no evidence captured. |

### 3.2 Gaps

| # | Gap | Why it matters | Sev | Fix |
|---|---|---|---|---|
| P1 | Elevation is bound to the user, not the session (`platform.ts:145-146`); only explicit sign-out ends it (`core.ts:347-350`). After idle/absolute expiry or a revoked session, a fresh sign-in on any device inherits the live elevation. | A bank auditor will read this as a session-binding failure of privileged access. | High | Store `session_id_hash` on the elevation; end it when the session ends; check it in `elevated()` and `app_elevated_super`. |
| P2 | No deputy alert, no combined-mode block (GAP-085, accepted risk R-66). | TPRM questionnaires ask for real-time alerting on privileged access. | High | Notify deputy / SecOps on `platform.elevation.started`; block four-eyes when no deputy is active. |
| P3 | Four-eyes requests do not notify the approver (only MFA resets do, `admin8.ts:441`); requests silently expire after 24 h. | Suspensions, refunds and closures stall. | High | In-app + email to every eligible approver, reminder before expiry. |
| P4 | No incident / breach communication tooling. | GDPR Art. 33, DORA and contracts require timely tenant notice. | High | Incident record with clock, tenant broadcast banner, status page, audited sends. |
| P5 | No staff lifecycle, access review or passkey recovery for platform staff. Losing one of two super admins freezes all four-eyes (`admin.ts:68`). | SOC 2 CC6 joiner-mover-leaver; operational continuity. | High | Four-eyes `platform.roles.change` route, quarterly recertification, deputy-approved recovery. |
| P6 | Elevation has no tenant/action scope; ticket not validated against an ITSM. | Least privilege: a finance ticket also unlocks erasure. | Med | Scope elevation by module and tenant; optional Jira/ServiceNow ticket check. |
| P7 | Support signs in with TOTP and opens sessions without step-up; passkeys mandatory only for super (`core.ts:635-651`). | Support reads a bank's members and audit log. | Med | Passkey for support, or step-up to open a session. |
| P8 | MFA reset identity checks are attestations without evidence. | MFA-reset social engineering; regulators expect proofing records. | Med | Call-back record, in-app sponsor confirmation, evidence reference. |
| P9 | No customer notice on suspend/close; no deletion certificate. | Contract notice periods; banks' exit plans need proof of deletion. | Med | Email admins/owners; signed deletion certificate after purge. |
| P10 | No DSAR access / portability workflow. | GDPR Art. 15 and 20. | Med | Four-eyes export of one person's data. |
| P11 | Help desk lacks assignee, SLA, priority, internal notes. | Enterprise support SLAs. | Med | Add them, or integrate an external ITSM as system of record. |
| P12 | Entitlements, usage and seats are demo-only. | Demo shows features the server does not meter; billing disputes. | Med | Build on the server or remove from the demo. |
| P13 | No tenant detail page in production (counts only). | Support jumps between Customers, Billing, Requests. | Low | Read-only tenant summary page. |
| P14 | Demo services allow `support` and rely only on `assertElevated` (`billing-admin.ts:33`, `rates.ts:35`). | Defence in depth in the demo. | Low | Restrict `assertRole` to `super`. |

### 3.3 QA use cases

**Super admin**
1. Given super with no elevation, when POST `admin/companies`, then 403 "Elevate to make changes." and nothing is written.
2. Given super, when POST `admin/elevation` without an assertion or with a reused or > 2-minute challenge, then 403 and `platform.elevation.refused` is logged with the reason.
3. Given super elevated, when they approve their own company-create request, then 403; a direct database vote is refused by `approval_vote_guard`.
4. Given super2 not elevated, when approving super's request, then 403; once elevated, the company and invitation are created and logged to both the platform and company logs.
5. Given an MFA reset naming super as approver, when super2 approves, then 403 "Only the named approver…", including requests older than the newest 200 (GAP-098).
6. Given only one active super admin, when a four-eyes request is made, then it is refused with "No other platform super admin…".
7. Given an elevation with 4 minutes left, then the chip shows "Ending soon" once; when it expires mid-submit, the form keeps its data, 403 is returned and `platform.elevation.expired` is logged once.
8. Given an elevated super whose session idle-expires, when they sign in again, then no elevation is live. **Expected to fail today (P1).**
9. Given an elevation of 61 minutes, a ticket "abc" or a reason under 15 characters, then 400; the database also refuses > 60 minutes.
10. Given a company in its 30-day closure window, when day 30 passes, then the purge deletes it; a cancel request afterwards is refused.
11. Given a credit of USD 999 after an earlier single-person credit of USD 500 on the same invoice, then it becomes four-eyes because totals are counted.
12. Given a super staff record set inactive mid-elevation, then the next request ends the session.

**Support**
13. Given support, when POST `admin/elevation/challenge`, then 403 "Only platform super admins can elevate."
14. Given support, when any `elevated()` route is called (billing, rates, IP block lift, erasures, closures, companies, approvals), then 403. Automate as a matrix over `admin8.ts:537-545`.
15. Given support requests an MFA reset with two of three checks, a ticket "x", or naming self/subject as approver, then 400.
16. Given no live grant for tenant X, when opening a support session, then 409; given a grant ending in 20 minutes, a 60-minute session ends at the grant's end.
17. Given a live support session, when the company admin revokes the grant, then the next view is refused and the end is logged in the company's log.
18. Given a support session, when reading risks or evidence, then refused; members, sign-in setting and audit log are readable and each view is logged.
19. Given support asks for an audit export, then it is pending; support cannot approve it; only the requester downloads, once, within 24 h.
20. Given a tenant user session, when calling any `admin/*` route, then 403.

### 3.4 Questions
1. Should elevation end with its session, and should it be scoped to a tenant or module?
2. Is an interim email alert on every elevation acceptable until GAP-085 ships? Who is the deputy?
3. Should support ever get time-boxed, customer-approved write access, or is read-only final?
4. Do support staff need passkeys?
5. How are super admins added, removed and recovered in production?
6. Build demo-only entitlements, meters and seat checks on the server, or remove them from the demo?
7. Contractual notice periods for suspension/closure; is a deletion certificate required?
8. Are DSAR export and incident/breach communication in scope, and through which channel?
9. Is an external ITSM (Jira, Zendesk) the help-desk system of record?
10. Is the 24-hour expiry on platform requests right with only two super admins?
## 4. Company Admin (`admin`, `admin2`) and Billing admin (`billing`)

Status key: **Built-S** means enforced in `front-end/src/server`. **Demo** means it works on synthetic in-browser data only.

### 4.1 Company Admin (in practice the CISO): realistic journeys and current state

**A1. First-day workspace setup.** The benchmark (Vanta, Drata, OneTrust) runs: SSO and SCIM → co-admin and team → roles → frameworks → identity provider, cloud and HR connectors → import existing policies and risks → setup checklist.

| Step | Selvara | Status |
|---|---|---|
| Platform creates the company with **one** first admin | `server/admin.ts:114-123` (four-eyes between super admins) | Built-S |
| MFA enrolment (TOTP or passkey) | SOD §12 | Built-S |
| SSO / SCIM | None. `SPEC_BOARDS.md:193` says "Skip: SSO configure (Enterprise stub only)" | **Missing** |
| Invite a co-admin, Owner or Billing admin | A different admin must approve (`core.ts:873-877`, `lib/rules.ts:69`) | Built-S, but **deadlocks** (G1) |
| Invite Members, Analysts, Auditors | 72 h single-use link (`core.ts:865`) | Built-S |
| Trusted networks, integrations, write API keys, enabling AI | Four-eyes with a second company admin (`core.ts:746, 788`, `exports.ts:248`, `vendorSettings.ts:100`) | Built-S, deadlocks |
| Pick frameworks, scope, N/A | One person; taking a framework out of scope needs no reason (`server/ws/assurance.ts:173-232`) | Built-S, weak SoD (G5) |
| Import risks | Staged, approver ≠ importer (`server/ws/risk.ts:759`) | Built-S |
| Import policies or controls | No route | **Missing** |
| Guided tour | `components/kit/Tour.tsx`, `data/tours/*` | Built (client) |
| Setup checklist with progress | None | **Missing** |

**A2. Daily cockpit.**
- KPIs, FocusCard and PostureBrief (`features/overview/OverviewModule.tsx:111-120`). Overdue items are filtered to the modules the role can open (`:80-84`).
- In production the trend deltas are hidden (`:69`) and the trend chart becomes a single line of text (`:126`), because no history exists yet. No empty state explains why. **Partial.**

**A3. Board reporting.**
- The board pack is HTML built in the browser and saved through "Print / Save as PDF" (`OverviewModule.tsx:87-107`). The export is audited (`server/ws/insight.ts:193-195`).
- There is no server-side version, no sign-off, and no snapshot tied to the board date.
- **Members can also export it** (`insight.ts:194`). **Partial.**

**A4. Approvals inbox.**
- My Work gathers four-eyes requests and Team requests, and the bell can approve or reject them (`insight.ts:50-89, 171-173`). **Built-S.**
- Requests expire after 72 h (24 h for some kinds), weekends included. Reminders and escalation were not found.
- Approving a privileged-role grant needs **no step-up** (`core.ts:848-857`), although creating a delegation does.

**A5. Delegation during leave.**
- Delegation lasts 1-14 days, requires step-up and cannot be chained (`server/ws/delegation.ts:125-196`).
- It covers only *named-approver* slots. Owned controls, risks, issues and tasks are not covered during the absence.
- The "Suspended" membership state has no route (`docs/guides/workflows/team.md:78`). **Partial.**

**A6. Emergency change.**
- Emergency publish works for policies (SOD §5).
- No company-level break-glass exists for anything else. **Partial.**

**A7. Offboarding.**
- Four-eyes when the person holds privileged access. Sessions end, grants are revoked and ownership is transferred (`server/ws/people.ts:5, 233`). The last admin cannot be offboarded (`server/directory.ts:97`).
- No automatic deprovisioning from the identity provider. **Partial.**

**A8. Audit-log review.**
- Built: hash chain, signed checkpoints, JSON/CSV export and evidence packages.
- The screen shows the newest 500 entries, filtered in the browser. Export covers the newest 5,000, with no date range (`docs/guides/workflows/auditlog.md:11, 69-72`).
- Missing: a SIEM stream, privileged-event alerts and review sign-off.
- **Only admins can read the log, so the people being logged are the people reviewing it.** **Partial.**

### 4.2 Billing admin: realistic journey and current state
The Billing admin opens `billingws` and `work` (`data/roles.json:218-224`), is never an approver (SOD §22), and is refused table export.

| Journey | Selvara | Status |
|---|---|---|
| View plan, cycle, invoices, payments | `server/ws/billingws.ts:25-40` | Built-S |
| Change or downgrade plan, see the impact, confirm, applies next period | Request goes to the platform (`billingws.ts:42-55`). The production form shows **no impact summary** (`ApiBillingWs.tsx:112-127`); the demo form does (`BillingFormPages.tsx:67-80`) | Partial |
| Withdraw a pending plan request | No route. Pending shows only as a disabled button with a `title` tooltip (`ApiBillingWs.tsx:56`), which keyboard and touch users cannot reach | Missing |
| Seats: usage, true-up, enforcement | Counted in the browser (`ApiBillingWs.tsx:33`); no seat check on the server for invite or join | Partial |
| Pay an invoice | Hosted checkout confirmed by webhook; refused while suspended (`billingws.ts:58-75`) | Built-S |
| Payment method, auto-pay, mandate | Production has none, by design (`billingws.ts:9-10`); the demo edits a fake card | Demo-only |
| Tax/VAT ID, PO number, billing address | None | Missing |
| Invoice document | `.txt` download (`ApiBillingWs.tsx:39`), not a tax-compliant PDF | Partial |
| Renewal, cancellation, notice periods, order form | None | Missing |

### 4.3 Gaps

| # | Gap | Why it matters | Sev | Fix |
|---|---|---|---|---|
| G1 | **Single-admin bootstrap deadlock (verified).** A company is created with one admin (`admin.ts:114`). Inviting or promoting an admin, Owner or Billing admin needs a *different* admin (`core.ts:873-877`, `secondAdminBlock` in `lib/rules.ts`). So do integrations, trusted networks, write API keys and enabling AI (`core.ts:746, 788`). The platform re-invite (GAP-078) applies only when there is **no** active admin (`admin.ts:128`). A real tenant therefore can never get a second admin or an owner. The demo seeds two admins, which hides this. The gap report does not list it. | Onboarding stalls on day 1. The tempting workaround, platform staff editing roles in SQL, breaks the "no standing platform access" rule. | **Critical** | Create companies with **two** first admins under platform four-eyes. Or allow a one-time, time-boxed bootstrap where an elevated platform super admin is the second vote, flagged and audited. Add an e2e test with a one-admin tenant. |
| G2 | Company Admin is all-powerful (`"ws": "*"`): user admin, GRC approver, sole audit-log reader, billing, API, AI and integrations. Two admins can approve each other's work. | Least privilege; three lines of defence | High | Split the role (section 9). Let an Owner or independent role be the second vote on admin grants. Recertify admins periodically. |
| G3 | No SSO (SAML/OIDC) or SCIM | Banks require identity-provider-enforced sign-in and automatic deprovisioning | High | Per-company SSO with forced SSO. SCIM 2.0 mapped to roles, with privileged roles still four-eyes. |
| G4 | No step-up when approving privileged role or invite requests (`core.ts:848`) | A stolen admin session can approve a peer's admin grant | Med | Step-up purpose `approval:team-role` |
| G5 | Taking a framework out of scope is one person with no reason; N/A is one person | Board and regulator numbers change without a second pair of eyes | Med | Reason plus four-eyes; show the scope history in the board pack |
| G6 | Audit log: newest 500 / 5,000 only; no date range, SIEM stream or review attestation; only admins read it | Regulators expect a full-period, independent review | Med | Server paging by date and actor, streaming connector, privileged-activity view, signed monthly review, independent reader role |
| G7 | Delegation covers approver slots only; no leave mode or suspension | Owned items go overdue during long leave | Med | Leave mode with cover for owned items; a usable Suspended state |
| G8 | Approvals expire in 72 h with no reminder or escalation (not verified) | Requests silently expire over weekends | Low-Med | Reminders at 50% and 90% of the window; escalation; business hours |
| G9 | Board pack is printed in the browser, not versioned, and Members can export it | No evidence of what the board saw; wider distribution | Med | Server-rendered, signed, versioned pack for admin and owner, tied to the board decision |
| G10 | Billing self-service missing: tax ID, PO, payment method, renewal, withdraw request, PDF invoices | Bank procurement needs POs and VAT-compliant invoices | Med | Billing profile, hosted payment portal, PDF invoices, renewal card, withdraw request |
| G11 | Seat limit not enforced on the server | Plan rules can be bypassed; numbers differ between screens | Low-Med | One server-side count, checked on invite, join and role change  **Done (gap G4): `server/seats.ts`, also on SCIM and single sign-on joins.** |
| G12 | Production plan form lacks the downgrade-impact summary the demo has | Modules or data lost without warning | Med | Reuse `PlanChangeSummary` with server data |
| G13 | Team table lacks MFA status, last sign-in and a privileged flag (`features/team/ApiTeam.tsx:62-67`) | Dormant or non-MFA privileged accounts go unseen | Low | Add the columns and a "Privileged accounts" filter |
| G14 | No setup checklist; no policy or control import | Slow time to value | Low | State-driven checklist; import through the draft/approve flow |

UX notes for this role:
- **Plan change.** "Change plan" is disabled with a tooltip only. Replace it with an inline status card: "Plan change to X waiting since …, Withdraw".
- **Pending requests.** Pending plan requests are invisible: only answered requests are listed (`ApiBillingWs.tsx:92`).
- **Deadlock copy.** "Add a second admin first." gives no way forward when adding an admin is the thing that is blocked.
- **Overview trends.** The production Overview needs an explicit empty state: "Trends appear after 30 days of history".

### 4.4 QA use cases
1. **G1 regression.** Given a company with exactly one active admin, when they invite a Company Admin, then a defined bootstrap approver is used, or the refusal gives a path forward. Today it returns 409 with no path.
2. Given admin A, when A changes their own role, then 403 "nobody changes their own role".
3. Given admins A and B, when A requests Owner for member M, then B approves with a reason of 10 or more characters, the role applies, `approval.team-role.*` is audited, and A cannot approve.
4. Given a role request for M, when M (now an admin) tries to approve it, then the approval is refused.
5. Given B is the last admin, when A demotes B, then it is refused.
6. Given a Billing admin, when they call `GET ws/data/audits` or `/ws/team`, then 403. When they POST `ws/exports/billingws`, then it is refused.
7. Given any approval request, then `billing` never appears among the eligible approvers.
8. Given a plan request already waiting, when a second one is submitted, then 400 "already waiting".
9. Given a suspended company, when Pay is pressed, then it is refused and `invoice.payment_refused` is audited.
10. Given 10 seats and 10 active members, when an 11th is invited, then the invite should be refused or flagged. **Refused since gap G4 (G11; `tests/unit/seats.test.ts`).**
11. Given admin A delegates to owner O and a policy names A as approver with O as author, then O cannot approve it on A's behalf.
12. Given a delegation, when it is created without a fresh step-up, or for 15 days, then it is refused.
13. Given privileged user P being offboarded by A, with no other admin or owner, then it is refused with "No eligible second approver".
14. Given `integration.connect` requested by A, when A approves, then it is refused. When B approves after a passing test, then the integration connects.
15. Given a Member, when POST `ws/overview/board-pack`, then it is allowed today. Decide (G9).
16. Given admin A takes framework F out of scope, then `framework.scope.out` is audited, today with no reason (G5).
17. Given 6,000 audit entries, when exported, then 5,000 come out. The UI should say so, and the chain head should verify.
18. Given an expired 72 h invite request, when B approves, then it is refused "expired" and the refusal is audited.

### 4.5 Questions
1. Two first admins at creation, or a platform-assisted bootstrap? Is a one-admin customer supported at all?
2. Split Company Admin into Workspace admin and Compliance lead, plus a read-only Internal Audit role? Can an Owner be the second vote on admin grants?
3. SSO and SCIM: when, and on which plan? Does company MFA still apply under identity-provider MFA?
4. Who outside the admins must review the audit log, and how often? Is SIEM export required?
5. Should framework scope and N/A changes need four-eyes?
6. Is the board pack a controlled record? Who may export it?
7. Billing: hard or soft seat limits? Are VAT ID, PO, PDF invoices and direct debit required for GCC and Pakistan banks? Can a Billing admin withdraw a plan request?
8. Should a Billing admin ever own issues or AI systems (open in SOD §22)?
9. Approval windows: business hours, with reminders and escalation?
10. Is a leave mode wanted beyond approver-slot delegation?
## 5. Control, Policy and Risk Owner (`owner`, `owner2`) and Risk Analyst (`analyst`)

### 5.1 Is the role model realistic?
Not for a regulated bank. Under the Three Lines model:
- **First line:** control owners (IT or operations managers) and risk owners (business heads who are accountable for a risk and accept it within delegated authority).
- **Policy owners:** function heads (CISO, Compliance, HR), with a separate approver that is often a committee.
- **Second line:** an operational or information-security risk function (analysts and a risk manager). It sets the method, challenges scores, owns KRIs and appetite and tests independently. It does not own or accept risks.
- **Acceptance authority:** a ladder: risk owner → department head → CISO/CRO → Risk Committee / Board.

Selvara's `owner` opens 20 modules and is effectively a GRC manager. It covers controls, policies, risk, issues, vendors, AI, trust, access approvals, people/offboarding and appsec. `owner2` exists mainly to demonstrate four-eyes. The combinations to watch:
- **Access and IAM approval sit inside a GRC owner role.** An owner can approve access requests and reviews, and nothing stops the same person owning the related policy or control.
- **Both sides of a control.** An owner can create a control, assign it to someone else, and record the manual test Pass. Only a note is required (see 5.2).
- **Inverted acceptance.** The risk owner is barred from accepting their own risk (`riskAcceptSodBlock`, `front-end/src/lib/rulesWs.ts:483`). Banks usually let the accountable owner accept, with the second line reviewing and challenging.

**Analyst scope.** The analyst opens overview, work, risk, issues, controls and evidence, which fits a second-line analyst only in part:
- **Good:** records independent tests, accepts evidence, scores risks and raises issues.
- **Questionable:** can **accept** risks up to Medium (`RISK_ROLE_RANK`, `rulesWs.ts:466`). The second line should not accept risk.
- **Missing:**
  - Cannot open Vendors, although TPRM is usually analyst work. The analyst can only raise a vendor request from My Work.
  - Cannot open Reports or Audits.
  - Cannot approve a risk review, which is Company Admin only (`rulesWs.ts:443`). So the challenge function sits with the admin, not the risk function.

### 5.2 Realistic journeys and current state

**A. Control lifecycle.** The benchmark runs:
1. Adopt from the library and map to frameworks.
2. Assign an owner and an independent tester.
3. Define the test plan: design and operating effectiveness, frequency, population and sample.
4. Run automated tests continuously and manual tests on a calendar.
5. The tester attaches a workpaper.
6. A reviewer signs off.
7. A Fail raises an issue with an SLA.
8. Retest.
9. Exceptions carry an expiry and a compensating control.
10. Periodic owner attestation.

| Step | Status | Detail (`front-end/src/server/ws/assurance.ts`) |
|---|---|---|
| Adopt and map | Built | Up to 200 controls at once. Title and domain cannot be edited afterwards. |
| Assign owner (never yourself) | Built | |
| Test plan and frequency | **Missing** | Tests are created with `cadence: "On demand"` (line 375). There is no frequency, due date or overdue state. |
| Record result | Built, weak | The only rule is that the recorder owns none of the covered controls (lines 395-404). A note of 10 or more characters is required. There is no evidence link, no reviewer and no sampling. |
| Automated tests | Partial | There is no scheduler. Connectors sync only when an admin opens Integrations. An automated Pass decays to "Needs data" after 3 days (lines 117-120). |
| Manual Pass without tests | Built | Requires independently accepted evidence (`passEvidenceBlock`, line 299). |
| Attestation | Built, weak | Owner only (line 283). No reviewer and no recurrence. |
| Exceptions | Built | 14-day request. The approver is neither the requester nor the control owner (line 357). Nobody is notified. |
| Fail → issue | **Missing on the server** | Only a `control.failed` webhook exists. Automation rules are demo-only (`features/team/services/governance.ts:21`), with no `team.rule` in `src/server`. |

**B. Policy lifecycle.** The benchmark runs:
1. Draft from a template.
2. Collaborative review.
3. Approver or committee.
4. Publish with an effective date.
5. Attestation campaign by audience, with a due date, reminders and manager escalation.
6. Exceptions register.
7. An automatic annual review task.
8. Policy-to-control mapping.

| Step | Status | Detail (`server/ws/policies.ts`) |
|---|---|---|
| Draft, submit, named approver | Built | The approver must not be the author, an editor or the owner (line 472). The approval window is 24-336 h. The approver must read to the end before deciding. |
| Emergency publish | Built | Retrospective approval within 5 business days. |
| Delegation | Built | 1-14 days (SOD §9). |
| Acknowledgement | Partial | Once per version. No audience targeting, due date or manager escalation. In-app reminder at most once a day. The required count may include roles that cannot acknowledge (not verified). |
| Annual review | Partial | Next review = effective date + cycle (line 240). The states are display only, and no review task is created (not verified). |
| Policy↔control mapping, exception register | Not found | Only emergency exceptions exist. |

**C. Risk lifecycle (ISO 27005).** The benchmark runs:
1. Context and appetite per category.
2. Identify.
3. Inherent score.
4. Evaluate against appetite.
5. Treat, with a target residual.
6. Residual informed by control effectiveness.
7. Time-bound acceptance by the right authority.
8. KRIs and a review cadence by rating.
9. Reporting to a committee.

| Step | Status | Detail (`server/ws/risk.ts`) |
|---|---|---|
| Identify, score 5×5 (inherent, current, residual), map, actions | Built | Seven categories, including AML. |
| Submit and approve | Built | Requires at least one mapped control. The approver is an admin who is neither the last editor nor the submitter (`rulesWs.ts:438-446`). |
| Accept at residual ≤ 15 | Built, single person | Rank ladder. Excludes the risk owner, the last editor and the submitter (`risk.ts:506-512`). **It does not require the review to be Approved, so a Draft risk can be accepted.** |
| Accept at residual > 15 | Built | An admin records Board evidence (reference, decision ≤ 90 days old, expiry ≤ 12 months). A second admin or owner verifies within 72 h. |
| Expiry and invalidation | Built | A sweep sets Expired. A higher residual withdraws the acceptance. |
| Appetite | **Partial** | One hard-coded watch level of 11 (`lib/riskData.ts:21`, `rulesWs.ts:412`). The Team "Risk appetite statement" setting is used by no rule, and `POST team/settings` maps to `lockoutSet` (`server/core.ts:921`), so it is probably not saved in production (not verified). |
| KRIs, per-category tolerance, review cadence, target residual, committee, loss events, RCSA | **Missing** | No matches in `src`. |
| Comments and attachments on risks | Missing | Board minutes are recorded as a file name only. |

**D. Issues** (`server/ws/issues.ts`):
- **Built:** owner, due date and Overdue text; four-eyes closure of High and Critical issues within 14 days.
- **Missing:** severity-based SLA. The Team SLA fields are display only (`features/team/SettingsTab.tsx:56-57`).
- **Missing:** escalation and approval for due-date extensions.
- **Weak:** Medium and Low issues can be closed by their creator.

**E. Evidence:**
- **Built:** reviewer ≠ contributor; requests with due dates; content checks.
- **Not scheduled:** the reminder cron is missing from `vercel.json` (decision D9).
- **Missing:** evidence validity or expiry.
- **Weak:** accepted evidence is replaced in place.

**F. Vendors, AI governance and audit preparation:**
- **Built:** vendor intake, tiered questionnaires, reassessment cadence, and three people for Critical vendors.
- **Missing:** analyst access to vendors, contracts, offboarding and continuous monitoring.
- **Built:** AI classification, impact assessment and 12-month review with four-eyes.
- **Built:** audit PBC items, information requests and population freeze.
- **Missing:** a sampling engine.

### 5.3 Gaps

| # | Gap | Why it matters | Sev | Fix |
|---|---|---|---|---|
| O1 | No test frequency, due date or overdue state; connectors do not run on a schedule | Operating effectiveness over a period is the basis of SOC 2 Type II and of bank supervisory testing | **Critical** | Test plan with frequency and next-due date; Overdue state in My Work; server cron for connectors |
| O2 | A manual test Pass needs only a note | One person can make a control effective; auditors reject testing without a workpaper | High | Require an evidence link, a reviewer ≠ tester, and the population and sample |
| O3 | No appetite or tolerance per category; hard-coded 11; Team appetite setting is a no-op | Board-approved appetite is a supervisory expectation | High | Versioned appetite matrix approved by four-eyes; breach flags used by acceptance rules |
| O4 | No KRIs | Operational-risk frameworks require KRIs with thresholds and trends | High | KRI object (metric, source, amber/red thresholds, owner, frequency), linked to risks; a breach raises an issue |
| O5 | No risk review cadence or next review date | A stale register is a common audit finding | High | Cadence by residual band; My Work task; Overdue state |
| O6 | Acceptance does not need an Approved review; acceptance at ≤ 15 is one person | Unreviewed risk gets accepted; there is no committee path below the Board | High | Require Approved; four-eyes at Medium/High; Risk Committee route |
| O7 | Acceptance SoD uses the last editor only; the accountable owner is excluded | Someone who scored the risk can still accept it after another person edits | Med | Track every scorer and editor since the last approval; owner proposes, authority approves |
| O8 | Control Fail raises no issue on the server; automation is demo-only | A failed control with no remediation record | High | Server rule engine, or built-in "fail → issue" with an SLA |
| O9 | No severity SLA, escalation or extension approval; SLA settings unused | Regulators track overdue remediation and extensions | High | Due date from severity; four-eyes extension; escalation |
| O10 | Medium and Low issues can be self-closed | Weak validation for most findings | Med | Company setting to require verification |
| O11 | No evidence validity or expiry | Last year's pen test still counts as a Pass | High | `validUntil` per evidence type; expiry → Needs evidence |
| O12 | Attestation not targeted; no due date or escalation | Attestation rates are reported to boards and regulators | Med | Campaigns with audience, due date, reminders, escalation |
| O13 | No automatic policy review task | Overdue policies | Med | Task to the owner 30 days before the due date |
| O14 | Notifications are in-app only; reminder cron not scheduled | Missed SLAs | Med | Email digest (title and link only); schedule the cron |
| O15 | One `owner` role bundles control, policy, risk, access approval and offboarding | Toxic combinations; fails bank internal-audit RBAC reviews | High | Split the role (see section 9) |
| O16 | Analyst lacks Vendors, Reports and Audits, but can accept risk | Misfit for a second-line role | Med | Give assess rights on vendors and reports; remove acceptance |
| O17 | No incident or loss-event register; no RCSA | Operational-resilience requirements | Med | RCSA campaigns; loss-event register linked to risks and controls |
| O18 | No comments or attachments on risks | The audit trail of challenge is missing | Med | Threaded comments; minutes in the evidence store |
| O19 | Accepted evidence replaced in place | Integrity of the audit trail | Med | Immutable versions |

### 5.4 QA use cases
1. Given owner A authored policy P and named owner B as approver, when A tries to approve, then the server refuses and the log shows no approval.
2. Given B is the named approver, when B edits the draft and then tries to approve, then it is refused because B is now an editor.
3. Given a 24 h approval window, when 25 h pass, then the request is Expired, the version returns to Draft, and a late approval is refused.
4. Given B delegates the approver slot to analyst C, then the delegation is refused (the delegate must be an admin or owner).
5. Given analyst C saved the scores, when C accepts the risk, then it is refused.
6. **Expected to fail today (O7).** Given C scored the risk and owner A then added an action, so A is now the last editor, when C accepts at a Medium residual, then it succeeds today and should be refused.
7. Given a residual of 12, when analyst C accepts, then it is refused with "accepted by an owner or admin".
8. Given a residual of 20, when an owner records the acceptance, then it is refused. Admin X records it and cannot verify it. A second admin or owner who is not the risk owner verifies within 72 h.
9. Given a Draft review, when an authorised owner accepts, then it succeeds today. A decision is needed (O6).
10. Given an Accepted Medium risk, when the residual rises to High, then the acceptance is invalidated, the status is Open, and `risk.acceptance.invalidated` is logged.
11. Given an acceptance that expired yesterday, then the risk is Expired, the owner is notified once, and Submit and Close are refused.
12. Given an open treatment action, when the owner closes the risk, then it is refused.
13. Given C uploaded evidence E, when C accepts E, then it is refused. Given D only attached a file to E, then D is refused as well.
14. Given reviewer R opened E and then E got a new file, when R accepts, then it is refused (changed since opened).
15. Given A owns control K, when A records a test result covering K, then it is refused.
16. Given K has no tests and no independently accepted evidence, when A sets Pass, then it is refused.
17. Given A requested an exception on K, owned by B, when A or B approves, then it is refused. Owner C approves with a reason, and the exception expires on its date.
18. Given analyst C owns a High issue and proposes closure, when C verifies, then it is refused. Reopening clears the verification, and the severity cannot be lowered.
19. Given K is shared with an engagement whose populations are frozen, when the owner changes K's mappings, then it is refused and the refusal names the engagement.
20. Given owner A, when A assigns a control or risk to themselves, then it is refused.

### 5.5 Questions
1. Split Control, Policy and Risk Owner, and add a Risk Committee or acceptor role? Who is the target first-line user?
2. Should the analyst lose risk acceptance, and gain Vendors, Reports, Audits and the risk-review challenge?
3. Should the accountable risk owner accept with second-line concurrence? Must acceptance require an Approved review?
4. Is a per-category appetite and tolerance matrix in scope? What should happen to the unused Team appetite and SLA settings? Is the hard-coded 11 intentional?
5. Are KRIs, RCSA and loss events on the roadmap?
6. Are test frequency, sampling and reviewer sign-off required? Which connectors must run on a schedule at go-live?
7. When will email and the reminder cron be enabled?
8. What are the due dates per severity? Do extensions need approval?
9. Should attestation campaigns target audiences, with due dates and escalation?
10. What default validity period should apply per evidence type?
## 6. Member (`employee`) and External Auditor (`auditor`)

### 6.1 Member: realistic journey and current state
The benchmark is the Vanta or Drata employee portal. The Member lands on My Work (`front-end/src/lib/rbac.ts:47-52`).

| # | Realistic step | Status | Evidence |
|---|---|---|---|
| 1 | Invite, then password or SSO, then MFA at first sign-in | **Built** | Email invite valid 72 h (`lib/rules.ts:9`, `server/core.ts:803-871`, `joinByInvite` `core.ts:408-427`). An authenticator app is mandatory, with recovery codes and optional passkeys (SOD §12). SSO/SCIM not found. |
| 2 | Onboarding checklist due within N days of hire | **Missing** | |
| 3 | Policy acknowledgement by audience, with an attestation statement, due date and escalation | **Built (strong core)** | Read-before-acknowledge is enforced on the server (`server/ws/policyReading.ts`): 403 if the version was not served to the person, 409 if it changed. Records are immutable, and members can raise a concern. Missing: audience targeting, due date, escalation and attestation wording. The scroll gate runs only in the browser. |
| 4 | Security awareness training and phishing simulation | **Missing** | |
| 5 | Device compliance (MDM agent or self-attestation) | **Missing / Demo-only** | Production shows "Not connected"; the demo uses invented posture (`docs/guides/workflows/people.md:11,178`). Members cannot attest. |
| 6 | NDA and background-check status | **Missing** | |
| 7 | Request access from a catalogue, approved by manager then system owner, time-bound | **Partial** | Members see only their own requests (`access.md:104-109`). The system is free text, and the approvers are admins or owners rather than the line manager. Grants never expire, and a requester cannot withdraw their own request. |
| 8 | One task inbox | **Built** | `server/ws/insight.ts:167-171` combines issues, risk actions, evidence requests and acknowledgements. |
| 9 | Report an incident or phishing | **Missing** | Issues is not a Member module. |
| 10 | Leaving: checklist, asset return, confidentiality acknowledgement | **Partial (admin side)** | Four-eyes offboarding ends sessions, revokes grants and transfers ownership (`people.md:53`). There is nothing on the member's side. Reassigning evidence requests and questionnaires is not verified. |
| — | Overview data exposure | **Concern** | The Member sees company-wide statuses, severities, due dates and control ids. Titles are blanked (`insight.ts:150-163`). The Member may also record a board-pack export (`insight.ts:194`). |
| — | Questionnaires | **Over-broad** | A Member can list, view and answer every customer questionnaire, and can upload and download knowledge-base documents. Assignment is not implemented. |

### 6.2 External Auditor: realistic journey and current state
The benchmark is the AuditBoard or Drata/Vanta auditor view.

| # | Realistic step | Status | Evidence |
|---|---|---|---|
| 1 | Invite scoped to one engagement, with MFA and time-boxed access | **Partial** | The auditor becomes a company member invited by **one** admin (`lib/rules.ts:28`). Engagement access is a separate grant by one admin or owner (`server/ws/audits.ts:275`). |
| — | Time box | **Built** | At most 180 days (`audits.ts:59`), checked on every request (`audits.ts:89,95`). Revoke is supported. **Demo:** "Send to auditor" has no picker and no end date. |
| — | Engagement scoping | **Built** | `auditorScope` (`audits.ts:136-150`) covers the live engagements' framework plus explicitly shared records. `scopeGuard` returns 404 for everything else (`:178`). Member ids are stripped. Overview returns `{}`. Covered by `e2e/auditor-scope.spec.ts`. Caveats: an auditor on two engagements sees the union of both; policies include the change log and emergency exceptions (GAP-019, accepted). |
| 2 | Framework, Type I/II, observation period | **Partial / misleading** | No period and no type. `period` is set to "Planning" (`audits.ts:270`) and then **overwritten with the access window** (`:285`). Evidence is not filtered by date. |
| 3 | Auditor-issued PBC list with owners and due dates | **Partial (inverted)** | Management writes PBC items as text, with no files and no due date. The auditor uses information and evidence requests instead (SOD §20). |
| 4 | Sampling with a seed | **Missing** | A population freeze exists (GAP-025). |
| 5 | Evidence comment, accept or reject | **Missing for auditor** | Comment is not implemented, and Approve and Reject are denied (`workflows/evidence.md`). |
| 6 | Walkthroughs | **Missing** | |
| 7 | Test of design and operating effectiveness per control | **Demo-only** | The "Control testing" tab (`features/audits/AuditDetail.tsx:27,190-200`) reads `tests[]`, which no server route writes. It is always empty in production. |
| 8 | Finding, then management response and action plan, then validation | **Partial** | The auditor drafts and management accepts it into an issue or declines it. There is no response or plan field. The auditor cannot edit or withdraw a finding. Notices go only to the engagement's creator (`audits.ts:472`). |
| 9 | Signed opinion and report | **Partial** | Plain-text "DRAFT REPORT" with the log chain head (`audits.ts:477-490`). |
| 10 | Read-only access, logged downloads, watermark | **Built, no watermark** | Downloads are audited (SOD §17). Table export is on by default for the auditor (SOD §18). |
| 11 | Account deactivated at the end | **Partial** | Engagement access expires, but **membership persists**. There is no dormant-account deactivation. The idle timeout is 30 min. |

### 6.3 Gaps

| # | Gap | Why it matters | Sev | Fix |
|---|---|---|---|---|
| M1 | No observation period; `period` is overwritten by the access window | A Type II opinion depends on testing within the period | High | Period start and end plus audit type; flag or filter evidence by date |
| M2 | Control testing and sampling missing (the tab is demo-only) | This is the core of fieldwork; workpapers must be traceable | High | Test record per control, a sample picker with a stored seed, and the result and exception |
| M3 | Auditor cannot comment on or reject evidence | Pushes the work to email and loses the trail | High | Sufficient / Insufficient with a reason, plus comment threads |
| M4 | Auditor membership never expires; invite and grant need one person | Dormant third-party accounts are a standard examiner finding | High | Auto-deactivate N days after the last engagement; optional four-eyes |
| M5 | No security awareness training or incident and phishing reporting | Regulators require annual training evidence | High | Training module or LMS integration; a "Report incident" form that feeds Issues |
| M6 | No management response on findings | Audit reports require responses with an owner and date | Med | Response, owner, target date and validation fields |
| M7 | Final report is a plain-text draft | No signed artefact for the board or regulator | Med | Template, sign-off, locked PDF and hash, or upload the auditor's own report as evidence |
| M8 | Member Overview shows company posture; Member can record a board-pack export | Need-to-know | Med | A personal home only; remove board-pack export for `employee` |
| M9 | Members see all customer questionnaires | Customer names and answers are confidential | Med | Assign to named contributors |
| M10 | No onboarding or offboarding checklists, device attestation, NDA or background tracking | Joiner-mover-leaver evidence | Med | Checklist templates, self-attestation with upload, MDM integration later |
| M11 | Access requests: free text, no manager, no expiry, no withdrawal | Least privilege and recertification quality | Med | Catalogue with system owners, manager → owner chain, time-bound grants, withdrawal |
| M12 | Acknowledgement not targeted; no attestation wording | Over-acknowledgement and weak evidence | Low-Med | Audience rules, due date, explicit statement |
| M13 | Auditor downloads not watermarked; export on by default | Leakage of PII-bearing evidence | Med | Watermark; make auditor export opt-in |
| M14 | Demo grant has no picker or end date | Demos misrepresent the time-box control | Low | Bring the demo in line with production |

### 6.4 QA use cases
1. Given an auditor with live access to AUD-01 and control C-5 not shared, when they open `/ws/controls/C-5`, then 404 and no data are returned.
2. Given an auditor, when they POST an edit to shared evidence, then 403 and an audit entry; no new version is created.
3. Given an engagement whose access ended yesterday, then lists are empty, direct ids return 404, and one "System" expiry entry exists.
4. Given a completed engagement, when the auditor drafts a finding or raises a request, then both are refused.
5. Given an assigned auditor who is not the lead, when they generate the report, then it is refused with the lead's name.
6. Given an auditor on two engagements, when they export Controls, then only shared controls appear, and `data.exported` is logged.
7. Given management revokes access with a reason under 10 characters, then the revoke is refused. With a valid reason, access ends for every assigned auditor at once.
8. Given an auditor whose role is changed to Member mid-engagement, then auditor routes are refused on the next request.
9. Given Member A, when A requests Member B's access request by id, then 404 is returned.
10. Given a Member, when they acknowledge a version that was not served to them, then 403. If it was served but changed since, then 409.
11. Given a Member acknowledged v3, when v4 is published, then the Member is due again and the v3 record is kept.
12. Given an auditor, when they try to acknowledge a policy, then it is refused and they are not counted in the percentage.
13. Given a Member opens Overview, then no titles, owners or names appear. Statuses and control ids do appear today: confirm this is intended.
14. Given a Member, when they POST `ws/overview/board-pack`, then the server accepts it today. A decision is needed (M8).
15. Given an invitation older than 72 h, when it is accepted, then it is refused and shown as Expired.
16. Given a new Member, when they sign in for the first time, then no page is reachable before an authenticator is enrolled.
17. Given a Member being offboarded who holds open evidence requests, then those requests are reassigned or flagged (not verified today).

### 6.5 Questions
1. Should the auditor, not management, own the PBC list?
2. Formal observation period and Type I/II: hide evidence outside the period, or flag it?
3. Auto-deactivate auditor membership N days after the last engagement? What is N?
4. Four-eyes for auditor invites and grants?
5. Should a Member see any company posture figures, or export the board pack?
6. Limit questionnaires to assigned contributors?
7. Training, phishing reporting and device attestation: build them in the product, or integrate with an LMS and MDM?
8. Access requests: approval by the line manager and the system owner, a system catalogue, expiring grants?
9. Watermark auditor downloads? Should auditor export be off by default?
10. Final report: generated and signed in Selvara, or the auditor's own report uploaded?
## 7. Vendor Contact (`vendor`) and Trust Center Visitor (`viewer`)

In production (`NEXT_PUBLIC_API_MODE=http`) both roles are account-less visitors. The demo build runs in browser memory (`features/vendorportal/services/vendorPortal.ts:1-5`).

### 7.1 Vendor Contact: realistic journey and current state
Benchmarks: Whistic, OneTrust Vendorpedia, SafeBase.

| # | Realistic step | Status | Evidence |
|---|---|---|---|
| 1 | Invite with magic link | **Built** | Token in the URL fragment `#t=` (not sent to the server or kept in logs). Only its hash is stored (`server/vendorportal.ts:84,90-93`). Expires after 30 days (`:79`). A new link replaces the old one. |
| 2 | Verify identity | **Built (strong)** | Confirm the invited address; a wrong address gets the same reply, and the link dies after 3 attempts (`:138-157`). Then an emailed OTP: 6 digits, 10 min, 5 tries (`server/visitor.ts:44-63`). Then TOTP with 10 recovery codes (`vendorportal.ts:182-290`). Nothing is returned before MFA (`:298-304`). |
| 3 | Share an existing trust profile, SOC 2 or SIG, with AI pre-fill | **Missing** | |
| 4 | Answer, save draft, upload evidence | **Built** | Debounced autosave (`ApiVendorPortal.tsx:147-152`). Uploads up to 4 MB with content checks and 60/h. **Malware scan only "when configured"** (SOD_MATRIX row 80). |
| 5 | Delegate sections to colleagues | **Missing** | The session is bound to one email (`:311`). Only the company can reassign the contact (GAP-047). |
| 6 | Two-way clarification threads | **Partial** | The admin reopens chosen questions with a note. The vendor has only a per-answer comment field, with no thread and no question back to the company. |
| 7 | Submit with attestation | **Partial** | Submitting locks the answers, increments the version and notifies the company (`:373-390`). Editing afterwards returns 409. **No attestation** (name, title, "true and complete"). |
| 8 | Respond to findings with a remediation plan | **Missing** | Nothing in the portal faces the vendor. |
| 9 | Certificate and insurance renewal reminders | **Missing** | Evidence has no expiry. |
| 10 | Annual reassessment pre-filled from the prior version | **Partial** | A cadence by tier exists (`server/ws/vendorSettings.ts:4-6`). Auto-send and pre-fill not verified, likely absent. |

**Tenant scoping of an identity with no tenant (verified, no cross-tenant path found).**
- The token hash resolves `{tenantId, qid}` (`vendorportal.ts:106-110`).
- The visitor session stores `tenantId` and `subject` (`visitor.ts:16`).
- Every later route reads them from the server session and never from the request body.
- Queries filter by `tenant_id` and set `app.tenant_id` for RLS (`server/ws/store.ts:227-234`, `server/db.ts:46`).
- The OTP key hashes purpose, tenant, subject and email together (`visitor.ts:21`).

Residual issues:
- **(a) One shared cookie.** The `__Host-vv` cookie serves both purposes, so verifying on any Trust Center silently ends an open vendor-portal session.
- **(b) One authenticator per customer.** A vendor that serves five banks enrols five authenticators.
- **(c) Demo personas misrepresent production.** The demo personas sit inside the workspace (`ws: questionnaires, trust`), which misrepresents the account-less production model.

### 7.2 Trust Center Visitor: realistic journey and current state
Benchmarks: Vanta Trust Center, SafeBase, Drata Trust.

| # | Realistic step | Status | Evidence |
|---|---|---|---|
| 1 | Branded public page | **Built** | `pages/trust/[ref].tsx`. Off until a second admin approves. Sections: FAQ, sub-processors, updates, live control status, documents (`lib/trustSections.ts:8-15`). |
| 2 | Certifications with badge, scope, auditor and validity | **Missing** | Certifications exist only as documents. |
| 3 | Verify with a work email | **Built** | Personal and disposable domains refused (`visitor.ts:80-87`), then an OTP. |
| 4 | Request gated documents | **Built** | Limits: 3/h per address, one pending, 10 per domain, 200 total. Requests from a company member's address are refused (`trustpublic.ts:120-141`). Grants are per person. |
| 5 | NDA click-through (versioned) or an MNDA on file | **Partial** | The record is `{at, by: masked email}` only (`trustpublic.ts:149`): no NDA version or hash, name, title or IP. No MNDA bypass. The NDA is accepted **after** approval, whereas the common practice is before. |
| 6 | Watermarked or view-only download | **Missing** | No watermark code anywhere. Downloads are server-mediated and audited (`:157-174`), with 401/404/403 for not verified, not granted, or NDA not accepted. |
| 7 | Subscribe to updates | **Built** | One-click unsubscribe (`:176-199`). |
| 8 | Access expires and can be revoked | **Partial** | Revoke takes effect at once (`server/ws/trust.ts:333-338`). **Grants never expire.** |

Abuse controls:
- **General limiter.** A per-IP limiter (`server/core.ts:947-964`) **fails open** (`:963`).
- **Per-route limits.** Codes 5/h per address and 30/h per IP; document opens 60/h per IP and **1,000/h per company**. One actor rotating IPs can use up the per-company cap and lock out real visitors.
- **Enumerable company codes.** A 404 versus a page reveals which codes exist (`trustpublic.ts:49-53`).

### 7.3 Gaps

| # | Gap | Why it matters | Sev | Fix |
|---|---|---|---|---|
| E1 | No watermark on NDA documents | A leaked SOC 2 or pen-test report cannot be traced | High | Stamp on the server with email, time and request id; store the hash |
| E2 | NDA record is thin (date and masked email) | Not evidence of who signed what | High | Versioned NDA text and hash, full name, title, company, IP, timestamp; MNDA bypass; accept before the request |
| E3 | Granted document access never expires | Least privilege and recertification | High | Expiry per grant (default 90 or 365 days), expiry email, re-request |
| E4 | No vendor findings or remediation loop | DORA, EBA and OCC outsourcing rules expect remediation tracked with the third party | High | Findings in the portal, vendor plan, due date, closure evidence, acceptance |
| E5 | Malware scanning optional | Banks must not download unscanned vendor files | High (go-live) | Make the scanner mandatory before vendor uploads are enabled |
| E6 | No delegation or collaborators | Questionnaires span InfoSec, Legal and IT, so contacts share credentials | Med | Same-domain collaborators, each with their own OTP and MFA, assigned to sections; the primary contact submits |
| E7 | No submission attestation | A named officer should attest | Med | Name, title, "true and complete" checkbox, audited |
| E8 | No document expiry or renewal | Lapsed SOC 2, ISO or insurance goes unnoticed | Med | Validity dates, reminders at 60/30/0 days, renewal upload |
| E9 | Reassessment not automated; no pre-fill | Annual reviews of critical vendors get missed | Med | Draft generated by the cadence for approval; pre-fill and diff |
| E10 | One-way clarification | Rework cycles | Med | Threaded comments per question for both sides |
| E11 | No certifications section on the Trust Center | Procurement looks for certifications first | Med | Certification object linked to a document |
| E12 | Limiter fails open; company cap can be used for DoS; enumerable codes | Availability and reconnaissance | Low-Med | Fail closed on public routes, WAF/bot protection, uniform 404 |
| E13 | Shared visitor cookie across purposes | Silent loss of a session | Low | One cookie per purpose |
| E14 | No session-expiry warning in the vendor portal (`ApiVendorPortal.tsx:88`) | Lost answers; WCAG 2.2.1 | Low | Warn 2 minutes before, with "Stay signed in" |

### 7.4 QA use cases
1. Given vendor A has a session for VQ-1 at tenant X, when they POST `vendor-portal/draft` with `qid=VQ-9` or a tenant Y id in the body, then only VQ-1 at X changes.
2. Given an OTP issued for VQ-1 at X, when it is used against a tenant Y questionnaire, then the code is refused with the one answer every code that does not work gets, and no session is created.
3. Given a valid link, when 3 wrong addresses are entered, then the link returns 404 and each attempt is audited. The correct address then fails too.
4. Given a wrong address is entered, then the reply is identical to the reply for the right address, and no code is sent.
5. Given a submitted questionnaire, when the vendor posts a draft or submits again, then 409 is returned and v1 is unchanged. Opening the original link again is refused.
6. Given a link older than 30 days, then "This link no longer works" is shown with guidance.
7. Given the OTP is done but MFA is not, when GET `vendor-portal/questionnaire` is called, then 403 is returned with no data.
8. Given Q3 and Q7 are reopened, when the vendor edits Q5, then the change is ignored. Submit requires new comments on Q3 and Q7.
9. Given a required "Yes" answer with no evidence, when the vendor submits, then 400 names the number of missing items.
10. Given the company is suspended mid-session, when the vendor saves, then 403 "not available" is returned.
11. Given an anonymous visitor, when they GET an NDA document file, then 401 or 404 is returned and the document name is never revealed.
12. Given a verified visitor with no grant, when they request a known NDA document id, then 404 is returned, the same as for a non-existent id.
13. Given a granted visitor who has not accepted the NDA, when they download, then 403 "Accept the NDA first". After acceptance, 200 is returned and `trust.nda.accepted` and `file.downloaded` are logged.
14. Given a granted visitor revoked mid-session, then the next download returns 404.
15. Given colleague B at the same domain as granted visitor A, when B verifies, then B sees only the count of NDA documents.
16. Given a gmail or mailinator address, when it requests a code, then 400 is returned with a specific message.
17. Given 61 document opens from one IP in an hour, then 429. Also confirm the behaviour of the 1,001st open company-wide.
18. Given a subscriber unsubscribes while the page is off, then they are removed.

### 7.5 Questions
1. Should vendors invite colleagues and assign sections, with only the primary contact able to submit?
2. NDA model: a hosted click-through, the customer's own NDA, an MNDA on file, or DocuSign? Accepted before the request or after approval?
3. Is watermarking a must-have? Visible stamp, forensic mark, or view-only?
4. What default expiry should Trust Center grants have? Can it be overridden per grant?
5. Should vendors see findings and propose remediation in the portal?
6. Should reassessment be sent automatically, or created as a draft that needs approval?
7. Is one authenticator per customer acceptable, or is a platform-level vendor identity planned?
8. Should Trust Center access be auto-approved by domain allowlist or CRM link?
9. Should public routes fail closed when the limiter is unavailable?
10. Is the malware scanner a hard go-live condition?
11. Should the demo `vendor` and `viewer` personas match the production model of an account-less visitor?
## 8. Hands-on UI/UX review (all 13 personas, demo build)

**How it was run.**
- `next dev` with each persona seeded the same way as `e2e/helpers.ts openAs`.
- Screens captured at 1280x900 for every persona, at 390x844 for four personas, and in dark mode for four screens.
- State tests:
  - no-results search;
  - empty submits;
  - `context.setOffline`;
  - a 4 s delay on JS chunks;
  - deep links to modules the role lacks;
  - session expiry with `page.clock.fastForward(65m)`.
- Lenses: design critique, the 10 UI states checklist, and the UI/UX priority rules.
- Selected screenshots are in `role-journeys/`.

**Fixed since UI_REVIEW_2 (verified):**
- Module skeletons (R1).
- Offline screen with Retry.
- Session expiry explains itself and keeps the draft (R4).
- Inline validation, with focus moved to the field.
- A "Your role does not open X" toast.
- The no-results message echoes the query.
- No sideways scroll at 390 px.
- A clean dark mode.

### 8.1 Design critique of each role's landing page

| Role | Finding | Sev | Recommendation |
|---|---|---|---|
| auditor | The demo auditor has **no live engagement**. Overview, Audits, Evidence and Controls are empty, and `/ws/audits/AUD-01` says "Audit not found" ([screenshot](role-journeys/auditor-audit-not-found.png)). The auditor journey cannot be demonstrated. | **Critical (demo)** | Seed one granted engagement for Morgan Blake (`services/audits.ts` `myEngagements`). |
| owner, analyst | They land on the same company-posture page as the admin ([screenshot](role-journeys/owner-landing.png)). The owner sees 141 company controls and a "121" badge, not "my controls, my policies in review, my risks". The analyst sees Audits and Vendors tiles and "Export board pack" for modules they cannot open. KPI tiles do not link anywhere. | Moderate | A role-aware home: "my queue" first, company posture below. Remove tiles for modules the role cannot open. Make tiles link to filtered lists. |
| admin, owner, analyst | Signals contradict each other: a green "+3 pts" on 27% compliance; "Upcoming audits 4, next in 86 days" next to a "Most urgent" audit whose fieldwork ended 16 days ago; the My Work badge, "approvals waiting" and the bell all give different counts. | Moderate | Tone should follow the level, not only the change. Use one definition of "next audit". Take every count from one place (continues R5). |
| super, super2 | The landing is an empty customer search ("Nothing is shown until you select a customer"). Pending approvals sit only in badges. | Moderate | An "Awaiting your decision" queue and recent customers above the search. |
| support | Shows a disabled "Onboard customer" primary button and an MFA badge counting a request support cannot approve. The initials render as "H" (`roles.json`). | Minor | Hide actions the role can never use. Badges count only what the viewer can act on. |
| employee | The primary purple button is "Overview". Five KPI tiles and a banner push the first task below the fold, past the first screen on a phone. | Moderate | Make the next task the primary action ("Acknowledge 5 policies"). Collapse the KPIs on phones. |
| vendor | One long free-text form with 12 textareas: no Yes/No/N-A, no upload per question, no due date. The requester is "ACME Ltd" here and "Example Co" in `/vendor-portal`. The link "expires on 09 Nov 2026" but still works (A-32). An empty submit gives 12 inline errors with no summary ([screenshot](role-journeys/vendor-submit-empty.png)). | Moderate | Structured answer types, evidence per question, a due date, an error summary with links to the fields, and a sticky progress bar with Save draft. |
| viewer | "Download" is disabled on public documents, with the reason only in a hover tooltip. The breadcrumb says "Your company". | Minor | Show the reason inline. Use the company name. |
| billing | "Billed to Example Co Ltd" in the Northwind workspace. Usage meters show "Screening checks" and "Identity verifications", which are KYC units, not GRC. Seats show 24/100 while Team lists 8. The sidebar group "Overview" holds only My Work. | Moderate | Fix the seed. Meter GRC units. Retitle the group. |
| admin Team | Two overflowing tab rows. The roster leaves out the analyst, billing, auditor, admin2 and owner2 personas, and lists "Sam Hayes" as a Finance Lead, which collides with the support persona. The MFA page lists different admins and requester names from the personas. | Moderate | Reconcile the seed data with `roles.json`. Use a single settings section menu. |
| shell (all) | Sidebar items are `<button>`, not links (`components/shell/Sidebar.tsx:188-215`). So there is no open in new tab, no middle-click and no URL preview, and screen readers announce buttons. | Moderate | Render nav items as `next/link` anchors. |
| owner Controls | Titles are cut at about 30 characters and "Mapped to" chips at 2 characters. At 390 px the Status column is off-screen ([screenshot](role-journeys/owner-controls-390.png)). | Moderate | Card or list layout on phones that keeps ID, title and status. |
| owner Add risk | Owner defaults to "J. Avery" when Owen Hart creates the risk. Scores are prefilled, so a risk can be saved with scores nobody chose. | Moderate | Default the owner to the creator. Require an explicit score choice. This also matters for SoD: the score is evidence of judgement. |
| all ws roles | "Good Morning" is in title case. The role chip is cut to "Control, Policy and Risk Own…". | Minor | Sentence case; wrap or shorten the role label. |

### 8.2 Is each home right for its role?
- **Employee.** Good: My Work, then the acknowledge modal (scroll to the end, then Acknowledge or Raise a concern), then a toast, then the badge count drops.
  - Gaps: "Request a new vendor" is offered without the Vendors module. There is no attestation wording on acknowledgement. Date formats are mixed. The policy record shows workforce statistics a member does not need.
- **Owner.** Gets the admin dashboard, not their own queue. There is no "Owner: me" filter on Controls.
- **Analyst.** Sees tiles and actions for modules it lacks.
- **Auditor.** Empty throughout the demo. "Settings" leads only to the profile.
- **Vendor, viewer, billing.** The breadcrumb root links to `/ws/overview`, which these roles cannot open. Clicking it shows "Your role does not open Overview" and bounces back ([screenshot](role-journeys/billing-breadcrumb-dead-end.png)). This dead end is reachable from every page.
- **Deep links to a module the role lacks.** They redirect with a toast. The toast disappears and the original URL is lost. A page with the reason and a "Request access" action would be better.

### 8.3 The 10 UI states

| Screen | State | Present? | Gap / fix |
|---|---|---|---|
| Controls search "zzqxnonsense" | No results | Yes | Has Clear search; add suggestions. |
| Auditor Evidence / Audits | Empty | Partly | "Nothing here yet." gives no reason (nothing shared, access not live) and no next step. A lime "✓ None" chip reads as success. |
| Third Parties, JS delayed 4 s | Loading / slow | Yes | The skeleton matches the layout. |
| AI Governance offline | No internet | Yes, but | After reconnecting it **stays on the error page**, although the banner promises pages load on reconnect. Retry on the `online` event (`features/registry.ts` error branch). |
| Overview offline | No internet | Yes | Cached content stays. |
| `/ws/issues/new`, expired after 65 min | Session expired | Yes | Reason shown, draft kept. |
| Add risk, empty | Validation | Yes | Inline, with focus moved to the field. |
| Vendor questionnaire, empty | Validation | Partly | 12 errors and no summary. The icon touches its text. |
| Employee acknowledge | Success | Yes | Toast, chip and badge update. |
| Deep link to a module the role lacks | Permission denied | Partly | Toast and redirect only. Add a persistent page with the reason and a path to request access. |
| Breadcrumb root (vendor, viewer, billing) | Permission denied | **No** | Point it at `landingPath(role)`. |
| Public Trust document (demo) | Disabled | Partly | Reason only in a tooltip. |

Not testable in the demo: slow-network progress for large evidence uploads, and the session-expiry warning in the production vendor portal (E14).

### 8.4 Accessibility notes
- **Sidebar.** Using buttons for navigation is the main structural issue.
- **Disabled controls.** Several disabled controls explain themselves only through `title` tooltips: "Change plan", public document download, Trust actions. Keyboard and touch users never see these. Use visible helper text.
- **Colour and status.** Status chips pair an icon with a label, as the design system requires. The "✓ None" lime chip for zero items breaks the meaning: a success colour on an empty state.
## 9. Proposed role model, tiered by plan

Owner decision for this review: Selvara serves both mid-market SaaS and regulated financial institutions, **tiered by plan**. The table below keeps today's simple roles for the lower tier and adds a split, bank-grade model for the regulated tier. Changing `front-end/src/data/roles.json`, `lib/rbac.ts` or `lib/sod.ts` requires explicit approval (AGENTS.md), so this is a proposal only.

### 9.1 Target roles

| Proposed role | Line | Replaces or splits | Core rights | Must never |
|---|---|---|---|---|
| Workspace Admin | IT / ops | `admin` (identity half) | Users, SSO/SCIM, integrations, settings, API keys | Approve GRC decisions; accept risk; read billing unless also granted |
| Compliance Lead (GRC Manager) | 2nd | `admin` (GRC half), part of `owner` | Framework scope, programme approvals, board pack, policy approval | Administer users; approve their own artefacts |
| Control Owner | 1st | `owner` (controls) | Own controls, attest, remediate issues | Record the test result on their own control |
| Control Tester | 2nd or independent | new (today `analyst` does part of it) | Record tests with a workpaper and sample, accept evidence | Own the controls they test |
| Policy Owner | 1st / function head | `owner` (policies) | Draft, submit, run attestation campaigns | Approve their own policy |
| Risk Owner | 1st (business head) | `owner` (risk) | Own risks, propose treatment and acceptance within authority | Accept above their authority band |
| Risk Manager (2nd-line analyst) | 2nd | `analyst` | Method, appetite, KRIs, challenge and approve risk reviews, vendor assessment | Accept risk; own risks |
| Risk Committee member | Governance | new | Accept risks above the band, approve appetite, verify Board acceptances | Accept a risk they own or scored |
| Access Approver / System Owner | 1st | `owner` (access) | Approve access to their systems, recertify | Approve their own access |
| Internal Auditor | 3rd | new | Tenant-wide read, including the audit log and change history; review sign-off | Change anything |
| External Auditor | External | `auditor` | One engagement, time-boxed, comments, reject evidence, samples | See outside the engagement; persist after it |
| Privacy Officer (DPO) | 2nd | new (RoPA today is platform-side) | RoPA, DSAR, DPIA | — |
| Member | 1st | `employee` | Personal home, acknowledgements, training, requests, incident reports | See company posture figures |
| Billing admin | Finance | `billing` | Unchanged; add tax ID, PO, withdraw request | Approve anything |
| Vendor Contact and Vendor Collaborator | External | `vendor` | Primary contact submits and attests; collaborators answer their assigned sections | Submit (collaborator) |
| Trust Center Visitor | External | `viewer` | Unchanged; add access expiry | — |
| Platform Super Admin, Platform Support | Platform | unchanged | As today, plus session-bound and scoped elevation | — |
| Platform Security Reviewer | Platform | new (deputy, GAP-085) | Receives elevation alerts; signs the monthly elevation review | Elevate |

### 9.2 How the tiers work
- **Standard tier (SaaS, SOC 2 / ISO 27001).** One person may hold several of the roles above. Ship presets so admins do not see the long list:
  - "Admin" = Workspace Admin + Compliance Lead.
  - "Owner" = Control, Policy and Risk Owner + Access Approver.
  - "Analyst" = Risk Manager + Control Tester.
  
  The per-record SoD rules that exist today still apply: never approve your own work.
- **Regulated tier (banks, FIs).** Roles are granted separately, and a **toxic-combination check** refuses these pairings on one person:
  - Workspace Admin + Compliance Lead.
  - Control Owner + Control Tester on the same control set.
  - Risk Manager + Risk Committee.
  - Any admin + Internal Auditor.
  
  This tier also switches on the stricter settings:
  - Four-eyes for framework scope changes and for acceptance at Medium and above.
  - Expiry on every external grant.
  - Watermarking.
  - Two first admins at creation.
- **Store the tier as a tenant setting.** It is not a separate code path. Every rule keeps reading `hasRole` and `sodReason`, and the preset only decides which roles a person can hold together.
## 10. QA strategy across roles

The per-role cases in sections 3.3, 4.4, 5.4, 6.4 and 7.4 are written so they can become Playwright e2e tests (`front-end/e2e/`) and server tests (`front-end/tests/`). Run them as follows.

1. **A role × route permission matrix as one generated test.** For every persona in `roles.json` and every route in `docs/rbac-matrix.csv`, assert the expected result:
   - 200, 403 or 404 at the server;
   - a hidden or denied state in the UI.
   
   This turns the RBAC matrix into a regression gate. Run it against both `NEXT_PUBLIC_API_MODE` values, so demo/production drift (X4) shows up as a failure.
2. **SoD negatives for every four-eyes kind** (SOD_MATRIX §3). For each kind, test three refusals: the requester approves; the subject approves; a delegate who is also the author approves. Also test that the database guard refuses a direct vote.
3. **Expected-to-fail tests for known gaps.** Mark G1 (one-admin tenant), P1 (elevation outlives its session), O7 (last-editor loophole), M8/G9 (Member board-pack export) and G11 (seat limit) with `test.fail()`. They then flip to passing once each gap is fixed, and nobody forgets them.
4. **Time-travel tests.** Use `page.clock` and server clock injection (`d.now()`) for:
   - expiry of approval windows, elevations, invites, auditor access, risk acceptances, exceptions and Trust grants (once built);
   - due and overdue transitions once X1 lands.
5. **The 10 UI states per module.** One spec per module covers empty, loading (delayed chunk), error (500 from the API), offline then online (assert auto-retry), no results, permission denied (deep link), session expired mid-form (assert the draft is kept), validation (empty submit plus error summary) and success.
6. **Cross-tenant isolation.** Use two seeded tenants. Every vendor, visitor, auditor and support session tries the other tenant's ids in the path, the body and the query. All must return 404 with no data.
7. **Accessibility.** Run axe on every landing page and form in both themes at 1280 and 390. Do a keyboard-only pass of each role's main journey: acknowledge, approve, submit a questionnaire, elevate.

## 11. Consolidated open questions for the product owner

> **Answered 2026-12-18:** questions 1, 2, 3 and 6, and the expiry and watermarking part of 8-9. See section 13 for the decisions and the resulting design, and section 13.8 for what is still open.

Grouped by decision. Per-role detail is in each section's "Questions".

**Role model and tiers**
1. Approve the role split in section 9? Which roles are in the first release of the regulated tier?
2. Is a one-admin company supported? If so, which bootstrap: two first admins, or a platform-assisted vote (G1)?
3. Should the accountable risk owner accept their own risk with second-line concurrence (bank practice), instead of being barred (today)?
4. Should the analyst lose risk acceptance and gain Vendors, Audits, Reports and the risk-review challenge?
5. Should a Member see any company posture, or export the board pack?

**Time and notifications**

6. Which schedules are needed at go-live: control test frequency, risk review cadence, evidence validity per type, issue SLA per severity, policy review lead time?
7. Email notifications: when, and in what form (title and link only)? Should approval windows count business hours, with reminders and escalation?

**External access**

8. Default expiry for Trust Center grants, auditor membership after the last engagement, and access grants.
9. Watermarking: visible stamp, forensic mark, or view-only? Should auditor export be off by default?
10. NDA model, and whether it is accepted before the request (common) or after approval (today).
11. Vendor collaborators and a vendor-facing findings and remediation loop: in scope?

**Audit**

12. Observation period and Type I/II on engagements; auditor-owned PBC list; sampling inside Selvara?
13. Final report: generated and signed in Selvara, or the auditor's own report uploaded as evidence?

**Platform**

14. Should elevation end with its session and be scoped by tenant or module? Who is the deputy (GAP-085)?
15. Platform staff lifecycle, super-admin passkey recovery, incident and breach communications, DSAR export: in scope and when?

**Billing and demo**

16. Seat limits hard or soft; VAT ID, PO and PDF invoices for GCC and Pakistan banks; withdrawing a plan request.
17. Are "Screening checks / Identity verifications" meant as billing units (they are KYC units, not GRC)?
18. Should the demo start the auditor with no access, so that an admin grant is the first step? Or seed a live engagement so the journey can be shown?
19. Should demo-only features (entitlements, usage meters, automation rules, the control-testing tab) be built on the server or removed from the demo?

## 12. Method and limits
- **How the work was done.** Six parallel reviews covered the role groups: platform; company admin and billing; owner and analyst; member and auditor; external roles. A sixth was a live walkthrough of all 13 personas. Critical claims were spot-checked in code: G1 at `server/admin.ts:114-128` and `server/core.ts:873-877`. Screenshots were checked too: auditor "Audit not found" and the owner landing.
- **Benchmarks.** Comparisons with commercial products come from general product knowledge. No vendor site was checked.
- **Unverified items.** Items marked "not verified" were inferred and not confirmed in code.
- **What was not changed.** No application code, protected file, workflow or dependency was changed.

## 13. Owner decisions (2026-12-18) and resulting design

Status: **decided, not built.** The rules below describe the target. `docs/security/SOD_MATRIX.md` (the contract) will be updated alongside the code that enforces each rule, so the contract never claims behaviour the code does not have. Several changes touch protected files: `lib/sod.ts`, `lib/rbac.ts`, `lib/approvals.ts`, `data/roles.json` and `vercel.json`. Each pull request will list those changes for explicit approval (AGENTS.md).

| # | Question | Decision |
|---|---|---|
| D1 | Split the roles (section 9)? | **Yes.** |
| D2 | How does a one-admin company get its second admin? | **Platform-assisted approval.** The first admin is the **Company Owner**, who adds and invites the others. |
| D3 | May the accountable risk owner accept their own risk with risk-team sign-off? | **Configurable per company,** by the Company Owner and by the platform super admin in the admin console. **Make every such option configurable.** |
| D4 | Which schedules at go-live? | **All** of them (section 13.4). |
| D5 | Outside-access expiry and watermarking | Recommendations in sections 13.5 and 13.6. |

### 13.1 Company Owner and platform-assisted approval (D2, closes G1)

**The role.** The Company Owner is the person the platform creates the company for. It is a new role.

- **Naming.** Today's persona `owner` ("Control, Policy and Risk Owner") is retired by the split (D1) into Control Owner, Policy Owner and Risk Owner. That frees the word "Owner" for the Company Owner without two roles sharing a name. Suggested id: `company_owner`.
- **Rights.** Everything a Workspace Admin has, plus:
  - inviting and assigning every role;
  - transferring the Company Owner role;
  - governance settings (section 13.2) within the limits the plan and the platform allow.
- **Limits.** The Company Owner is still bound by every per-record SoD rule: never approve your own request, never be the subject of your own approval.
- **How many.** One Company Owner at a time.
  - Transferring the role is four-eyes.
  - If the Company Owner leaves, the platform's existing re-invite path (GAP-078) widens from "no active admin" to "no active Company Owner".

**Bootstrap flow.**
1. Platform super admin A requests the company with the Company Owner's email. Super admin B approves. This is unchanged.
2. The Company Owner accepts the invite and enrols MFA.
3. Non-privileged roles (Member, Analyst / Risk Manager, External Auditor, Control/Policy/Risk Owner) are invited directly, as today.
4. Privileged roles (Workspace Admin, Compliance Lead, Risk Committee, Billing admin, Internal Auditor) normally need a second company approver. **While the company has no eligible second approver,** the request goes to the platform approvals queue as a **platform-assisted approval**:
   - An elevated platform super admin decides it with a reason.
   - The approver sees only the request: email, role, requester and reason. They see no workspace data, so the "no standing platform access" rule still holds.
   - The decision is written to both the platform log and the company log, with the flag `platform_assisted: true`.
   - It expires after 72 h, like company requests.
5. **The mode switches itself off.** Once the company has an eligible second approver, it ends for that kind. If the company later drops back to one approver (for example a leaver), it can come back only through platform four-eyes.
6. **Scope.** Platform-assisted approval is limited to **people decisions** (invites and role grants). Workspace configuration (integrations, write API keys, enabling AI, trusted networks) waits for a second company approver. The platform should not approve changes to a customer's data flows. Once step 4 works, the message "Invite a second admin first" leads somewhere.
7. **Transparency.** While the mode is on, the Company Owner sees a banner: "Your company has one approver. Selvara platform staff approve privileged role changes until you add a second admin. [Invite an admin]". Each platform-assisted decision also appears in the company audit log.

**QA.**
- **One-admin tenant.**
  - Given a company with only its Company Owner, when they invite a Workspace Admin, then a platform-assisted request is created.
  - A non-elevated super admin cannot decide it.
  - The Company Owner cannot decide it.
  - On approval the invitation is created and both logs carry `platform_assisted`.
- **Mode switches off.** Given a second admin joins, then the next privileged invite goes to that admin, and the platform queue refuses it.
- **Scope.** Given a one-approver company, when `integration.connect` is requested, then it is refused with the path "Invite a second admin first", and no platform request is created.

### 13.2 Configurable governance settings (D3)

All the policy choices found in this review go into **one settings registry**. The current scattered settings fold into it: lockout, retention, export permissions, credential policy, upload limit, policy window, vendor rules and trusted networks. So do the unused `appetite`, `reviewCycle`, `controlSla` and `critSla`. The server reads the registry, and the UI only shows it.

**Three layers, strictest wins.**
1. **Plan tier** (Standard or Regulated). Each setting has a default and, in the Regulated tier, a **limit**: the least strict value allowed.
2. **Platform, per company.** In the admin console, under Customers › company › Governance, an elevated super admin can set the company's baseline, tighten a limit, or **lock** a setting (for example where a regulator requires it). Changes are four-eyes between super admins, with a reason.
3. **Company Owner.** In Team & Rules › Governance, the Company Owner sets values inside the limits above. A locked setting shows the lock and the reason.

**Change control for every setting.**
- **Tightening** (stricter) is one person: the Company Owner, audited.
- **Loosening** is four-eyes: a second company approver, or platform-assisted while the company has none. It needs a reason of 15 or more characters and an effective date, and every admin and the Compliance Lead are notified.
- **Versioned.** Every change is a new version: who, when, why, before and after. The settings history goes into the auditor evidence package and the board pack. Changes made during an audit's observation period are flagged to the auditor.
- **Not retroactive.** In-flight approvals keep the rule version they started under. The request stores it.
- **Deny by default.** A missing or unknown value means the strictest value.

**Never configurable (product invariants).** "Make all options configurable" applies to policy choices, not to the core controls that make the evidence trustworthy. These stay fixed for every tier, because if a customer could switch them off, auditors could not rely on any Selvara record:
- no self-approval;
- reviewer ≠ contributor;
- the requester and the subject never decide;
- every decision is audited, and the log is hash-chained;
- four-eyes on loosening a setting;
- read before acknowledging;
- tenant isolation.

**Setting catalogue (first version).** Std = Standard tier default. Reg = Regulated tier default. Limit = least strict value the Regulated tier allows.

| Area | Setting | Options | Std | Reg | Limit (Reg) |
|---|---|---|---|---|---|
| Risk | Risk owner may accept own risk (D3) | Never / With second-line concurrence / Alone | With concurrence | With concurrence | With concurrence |
| Risk | Acceptance needs an Approved review | Yes / No | Yes | Yes | Locked Yes |
| Risk | Acceptance authority per residual band | Matrix: band → role | Low: Risk Owner; Med: Risk Manager; High: Compliance Lead; >15: Risk Committee + Board evidence | Same | Board evidence above 15 always |
| Risk | Four-eyes on acceptance from band | Low / Medium / High | High | Medium | Medium |
| Risk | Longest acceptance | 3-24 months | 12 | 12 | 12 |
| Risk | Appetite and tolerance per category | Matrix | Moderate everywhere | Set by the company | Changes always four-eyes |
| Risk | Analyst / Risk Manager may accept | Yes / No | No | No | Locked No |
| Risk | Review cadence by band | Months per band | Crit/High 3, Med 6, Low 12 | Crit/High 3, Med 6, Low 12 | Crit/High ≤ 3 |
| Controls | Manual test needs an evidence link | Yes / No | Yes | Yes | Locked Yes |
| Controls | Reviewer sign-off on test results | Off / High-risk controls / All | Off | All | High-risk controls |
| Controls | Sample required for manual tests | Yes / No | No | Yes | Yes |
| Controls | Owner attestation needs a reviewer | Yes / No | No | Yes | Yes |
| Controls | Longest exception | 1-12 months | 12 | 6 | 6 |
| Controls | Connector sync interval | 6 / 12 / 24 h | 24 | 24 | 24 |
| Policies | Approver | Named person / Committee (n of m) | Named | Named or committee | Named |
| Policies | Review cycle | 6 / 12 / 24 months | 12 | 12 | 12 |
| Policies | Acknowledgement due | 7-60 days | 14 | 14 | 30 |
| Policies | Escalate overdue acknowledgement to manager after | days | 7 | 7 | 14 |
| Policies | Attestation statement on acknowledgement | On / Off | On | On | Locked On |
| Policies | Emergency publish, retrospective window | Off / 1-10 business days | 5 | 5 | 5 |
| Issues | SLA by severity (days) | Per severity | Crit 7, High 30, Med 90, Low 180 | Crit 7, High 30, Med 60, Low 120 | Crit ≤ 14, High ≤ 45 |
| Issues | Due-date extension needs approval | Yes / No | Yes | Yes | Locked Yes |
| Issues | Verification to close Medium and Low | Yes / No | No | Yes | Yes |
| Evidence | Validity per evidence type | Months | Pen test 12, SOC/ISO report 12, access review 3, configuration screenshot 3, other 12 | Same | ≤ the Std values |
| Access | Privileged grant length (section 13.5) | days | 90 | 30 | 90 |
| Access | Standard grant recertification | months | 12 | 6 | 6 |
| Access | Request approval chain | Admin / Manager → System owner | Admin | Manager → System owner | Manager → System owner |
| Approvals | Window and reminders | hours (business hours) | 72 h, reminders at 50% and 90% | 72 h | 120 h |
| Approvals | Step-up to approve privileged requests | Yes / No | Yes | Yes | Locked Yes |
| Visibility | Member sees company posture | Off / Summary | Summary | Off | Off |
| Visibility | Who may export the board pack | Roles | Owner, Admin, Compliance Lead | Company Owner, Compliance Lead | Same |
| Audit log | Independent reader (Internal Auditor) required | Yes / No | No | Yes | Yes |
| Audit log | Privileged-activity review | Off / Monthly / Quarterly | Quarterly | Monthly | Monthly |
| External | All expiry values in section 13.5 | | | | |
| External | Watermark mode per document class (section 13.6) | Off / Stamp / View-only | See 13.6 | See 13.6 | Stamp |
| Existing | Lockout, credential policy, retention, legal hold, export permissions, upload limit, trusted networks, vendor rules | As today | As today | As today | Existing four-eyes rules kept |

**Implementation notes.**
- The rules in `lib/rulesWs.ts` and the server handlers take a `settings` argument instead of constants (for example the hard-coded watch level of 11).
- One table `company_settings(company_id, key, value, version, set_by, reason, effective_at)` under RLS, plus `plan_setting_limits` and `platform_setting_locks`.
- `POST team/settings` today maps to `lockoutSet` (`server/core.ts:921`). It is replaced by a registry route that checks type, range, tier limit, lock and change control.

### 13.3 Role model after D1 and D2
Section 9.1 stands, with one change: **Company Owner** is added above Workspace Admin. In the Standard tier the presets are:
- "Company Owner" = Company Owner + Compliance Lead.
- "Admin" = Workspace Admin + Compliance Lead.
- "Owner" (renamed **"Process Owner"** in the UI, to avoid a clash with Company Owner) = Control, Policy and Risk Owner + Access Approver.
- "Analyst" = Risk Manager + Control Tester.

The Regulated tier grants roles one by one, with the toxic-combination check (section 9.2). Persona migration in `data/roles.json`:
- `admin` → `company_owner`, and `admin2` → Workspace Admin;
- `owner` / `owner2` → Process Owner preset;
- `analyst` → Risk Manager;
- add Internal Auditor and Risk Committee personas.

### 13.4 Schedules at go-live (D4)

**One scheduler.** A single Vercel cron (hourly) calls `cron/tick`, which runs each due job. Each job:
- is idempotent (safe to run twice);
- takes its cadence from the settings registry;
- writes `system.job.run`, and `system.job.failed` with a platform alert;
- delivers through My Work, in-app notices and email (title and link only, never record content).

Adding the cron changes `vercel.json`, which is a protected file and needs approval (this was deferred as decision D9). Email needs a configured provider.

| # | Job | What it does | Default cadence or trigger |
|---|---|---|---|
| 1 | Control test due | Creates the test task at its frequency; Overdue state; escalates to the Control Owner's manager | Per test frequency; overdue check daily |
| 2 | Connector sync | Runs automated tests; a Pass decays to "Needs data" after 3 days without sync | Setting (24 h) |
| 3 | Evidence validity | Expired evidence moves its control to Needs evidence; reminders before expiry | Daily; reminders 30 and 7 days before |
| 4 | Evidence request reminders | Existing `cron/reminders`, now scheduled | Daily |
| 5 | Risk review cadence | Review task by band; Overdue state | Daily check |
| 6 | Risk acceptance expiry | Existing sweep | Daily |
| 7 | Control exception expiry | Existing | Daily |
| 8 | KRI collection | Pulls or asks for the KRI value; a threshold breach raises an issue (once KRIs exist, O4) | Per KRI frequency |
| 9 | Policy review | Task to the Policy Owner before the due date | 30 days before |
| 10 | Policy acknowledgement | Reminders, then escalation to the manager | Daily; escalation per setting |
| 11 | Issue SLA | Overdue state and escalation | Daily |
| 12 | Vendor reassessment | Creates a pre-filled draft for approval, by tier cadence | Daily check |
| 13 | Vendor document expiry | Reminders to vendor and owner | 60, 30 and 0 days |
| 14 | AI system review | 12-month review task | Daily check |
| 15 | Access recertification | Opens review campaigns | Privileged quarterly, standard per setting |
| 16 | Access grant expiry | Ends expired grants; warns the holder and approver | Daily; warning 7 days before |
| 17 | Dormant accounts | Flags, then deactivates (four-eyes for privileged) | Daily |
| 18 | Auditor access and membership | Expires engagement access (existing); deactivates membership after the last engagement | Daily |
| 19 | Trust Center grant expiry | Ends grants; expiry email | Daily; warning 14 days before |
| 20 | Vendor link expiry and reminders | Reminds before the link expires | 7 and 2 days before |
| 21 | Approval reminders and expiry | Reminders at 50% and 90% of the window; expiry | Hourly |
| 22 | Platform elevation review | Monthly review task for the Platform Security Reviewer | Monthly |
| 23 | Platform staff recertification | Quarterly review | Quarterly |
| 24 | Privileged-activity log review | Review task for the independent reader | Per setting |
| 25 | Report distribution | Existing schedules | As configured |
| 26 | Audit-log checkpoint, retention purge, closure purge, invite expiry | Existing | As today |

### 13.5 Recommended expiry for outside and privileged access (D5)

The reasoning behind the defaults:
- **90 days for most outside access.** This lines up with quarterly access reviews and the usual life of a shared report.
- **Shorter in the Regulated tier.** Banks' outsourcing and third-party guidance expects least privilege and periodic recertification for outside parties.
- **Warnings before access ends.** Every value warns before expiry and offers a one-click re-request, so a short default does not become a support burden.

These values are recommendations and need compliance review.

| Access | Std | Reg | Range allowed | Warning | On expiry |
|---|---|---|---|---|---|
| Trust Center NDA document grant | 90 days | 90 days | 7-365 (Reg ≤ 180) | Email 14 days before | Access stops; one-click re-request; the NDA is reused if its version is unchanged |
| Trust Center NDA acceptance | 12 months or a new NDA version | Same | 3-24 months | — | Accept again before the next download |
| Trust Center visitor session | 15 min idle, 8 h max | Same | Existing | — | Verify again |
| Vendor questionnaire link | 30 days | 14 days | 7-30 | 7 and 2 days before | Link dead; the company resends |
| Vendor collaborator (E6) | Until submission | Same | — | — | Access ends at submission |
| Vendor portal session | 15 min idle, 8 h max | Same | Existing | 2 min before, with "Stay signed in" | Draft kept |
| External auditor engagement access | Engagement planned end + 14 days | Planned end + 7 days | ≤ 180 days | 7 days before, to the lead auditor and the granter | Access ends; extension is a new grant |
| Auditor membership with no live engagement | Deactivate after 30 days | 14 days | 7-90 | 7 days before | Deactivated; account deleted after 90 days inactive |
| Internal privileged access grant | 90 days | 30 days | 1-180 (Reg ≤ 90) | 7 days before | Revoked unless recertified |
| Internal standard access grant | Recertify at 12 months | 6 months | 3-12 | Campaign | Revoked if not kept |
| Support consent grant | 4 h | 2 h | 1-8 h | In the session | Session ends |
| Platform elevation | 30 min | 30 min | ≤ 60 min, ends with the session (P1) | 5 min before (existing) | Ends |
| Approver delegation | ≤ 14 days | ≤ 14 days | Existing | 1 day before | Ends |
| Invitations | 72 h | 48 h | 24-168 h | — | Expired; resend |
| Dormant member | Flag at 60 days, deactivate at 90 | Flag at 45, deactivate at 90 | 30-180 | Email at the flag | Deactivated (four-eyes for privileged) |

### 13.6 Recommended watermarking (D5)

**Principle:** stamp on the server, at the moment of download, with a unique id that ties the copy to one person and one download.
- A stamp applied in the browser can be bypassed.
- PDF "no copy / no print" flags are removed in seconds, so do not rely on them.

**What every protected download gets.**
1. **A visible stamp** on every page:
   - a diagonal line at about 15-20% opacity, plus a footer;
   - text: `CONFIDENTIAL · {full name} · {email} · {organisation} · {UTC date and time} · Ref {download id}`.
   
   It must survive printing and screenshots, and it tells the recipient they are identifiable. That is the main deterrent.
2. **An invisible trace.** The download id goes in the PDF metadata (XMP). The SHA-256 of the exact file served is stored with the download id in the audit log (`file.downloaded`). A leaked copy can then be matched to one download, even after the visible stamp is cropped.
3. **A per-grant download cap.** Default 5 downloads per document per grant. More than that suggests sharing.

**Treatment per document class.**

| Document class | Std | Reg | Notes |
|---|---|---|---|
| Trust Center public documents | None | None | Public; integrity hash only |
| Trust Center NDA documents (SOC 2 report, ISO certificate, policies) | Stamp | Stamp | |
| Pen-test reports and other "highly sensitive" | Stamp | **View-only** (stamped viewer, no download) | View-only only deters; the stamp on the rendered pages is what traces |
| Auditor evidence downloads | Stamp | Stamp | Auditor table export off by default in Reg (M13) |
| Board pack, report packs, audit-log exports | Stamp ("Prepared for … · version …") | Stamp | Also stores the version (G9) |
| Vendor uploads opened by company staff | None, logged | None, logged | Internal use |

**File types.**
- PDFs and images are stamped. Images are converted to PDF.
- For gated documents in the Regulated tier, only PDF uploads are accepted, so every gated file can be stamped.
- In Standard, other types download unstamped, with the download id in the file name and the audit log.

**Build notes.**
- Stamping needs a PDF library. `pdf-lib` (MIT, pure JavaScript, works in serverless functions) is the usual choice.
- A new dependency needs your approval and must pass `.github/scripts/check-licenses.mjs`.
- Stamp per request and stream the result. Gated files stay small (4 MB upload limit today), so the cost per download is low.
- Forensic (invisible, crop-proof) watermarking is a later option. It is only needed if customers ask for it.

### 13.7 Delivery order
1. **ADR and contract.** Record D1-D5 as an architecture decision. Add the target rules to SOD_MATRIX as "decided, not built".
2. **Phase 1, unblock real tenants.** Company Owner role, platform-assisted approval (13.1), the settings registry skeleton with the risk settings (D3), and the scheduler with jobs 1-11 and 21 (protected files: `roles.json`, `sod.ts`, `approvals.ts`, `vercel.json`).
3. **Phase 2, roles.** The role split with presets and the toxic-combination check (13.3); persona and seed migration; role-aware homes (section 8).
4. **Phase 3, outside access.** All expiries (13.5), watermarking (13.6), the NDA record, vendor collaborators, and the remaining jobs. Delivered in four slices (3a to 3d); see `DECISIONS.md` item 10.
5. **Phase 4, the rest** of the top 15 (section 1.1). In slices:
   - 4a: elevation bound to its session, and the other super admins alerted (item 4);
   - 4b: unscanned vendor files refused, and no auditor export by default on Regulated (items 10 and 11);
   - 4c: manual test Pass rules (evidence, sample, sign-off), test frequency and evidence validity, scheduler jobs 1 and 3 (items 2 and 6). Validity is set per evidence kind (gap G4, 2026-12-19: penetration test, SOC or ISO report, access review, configuration screenshot, other; evidence keeps its file format as `type`). Overdue tests go to each control owner's manager (gap G4, migration 0044), or to the admins for an owner with none.
   - 4d: acceptance after an Approved review, no analyst acceptance, a second person from a residual band with the Risk Committee route for High, and appetite per category (item 8). The catalogue's per-band authority matrix is not a setting yet: the role ranks stay as built (owner or admin up to High, Board above 15).
   - 4e: engagement type and period, the auditor's verdict on shared evidence, and engagement control test records with a seeded sample (item 7). Changes to governance settings during the observation period are flagged to the engagement's auditors since gap G4 (ACC-48).
   - 4f: the breadcrumb root goes to the role's own start page, a module that failed to load offline retries when the connection returns, a Member works only on the questionnaires they wrote, edited or were assigned (admins and owners assign them), and the Vendor contact is no longer a role a company admin grants (items 12, 13 and 15, gap X4). Then (4f, second part): sidebar entries are links (open in a new tab, middle-click, the address on hover; a module's sections open with its chevron, now a labelled 24-pixel button); the demonstration filters questionnaires by assignee as production does, seeds a live engagement for the External Auditor persona (AUD-06, led by Morgan Blake, with shared records), and the Billing admin's demonstration meters count Selvara's own units, with seats matching the team. Not done: the demonstration still shows plan entitlements that production does not enforce. Since gap G4 the seat limit is enforced on the server (ACC-49); module entitlements wait for question 6.

### 13.8 Answered 2026-12-18
All five questions were answered (`DECISIONS.md`, "Role journeys review"). A deputy is added. Platform-assisted approval covers people decisions only. Settings are managed by the Company Owner, who may delegate them to other company admins. The protected-file changes and `pdf-lib` are approved. Each company chooses its email sender: the platform provider, or its own Microsoft 365, Google Workspace or other service.

### 13.9 Previously open (kept for the record)
1. **Company Owner deputy.** One Company Owner only, or also a named deputy for continuity (recommended for the Regulated tier)?
2. **Scope of platform-assisted approval.** People decisions only (recommended), or also integrations, write API keys and enabling AI?
3. **Who changes settings in a company.** Only the Company Owner, or may a Workspace Admin also *tighten* settings?
4. **Defaults.** Confirm the Standard and Regulated defaults in 13.2 and 13.5 with compliance.
5. **Approvals for protected changes.** Do you approve `pdf-lib` as a new dependency, and the cron entry in `vercel.json` (protected)?
6. **Email provider** for notifications and reminders.
