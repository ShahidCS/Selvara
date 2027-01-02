# Selvara

> **Draft for review.** Deployment and security configuration require technical, security and management review before production use. This guide describes the code as built; where something is not built it says "Not implemented".

**A governance, risk and compliance (GRC) platform for regulated organisations.** One control set, mapped to every framework you answer to, with the evidence, approvals and audit trail that auditors and regulators expect.

[![Security](https://github.com/ShahidCS/Selvara/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/ShahidCS/Selvara/actions/workflows/security.yml)
[![Deploy staging](https://github.com/ShahidCS/Selvara/actions/workflows/deploy-staging.yml/badge.svg?branch=staging)](https://github.com/ShahidCS/Selvara/actions/workflows/deploy-staging.yml)
![Licence: proprietary](https://img.shields.io/badge/licence-proprietary%20(all%20rights%20reserved)-lightgrey)
![Node 20.9+](https://img.shields.io/badge/node-%E2%89%A520.9-339933) <!-- generated:release-badge -->![Release: v0.10.0](https://img.shields.io/badge/release-v0.10.0-5b36e0)<!-- /generated:release-badge -->
![Status: server built, in review](https://img.shields.io/badge/status-server%20built%2C%20in%20review-blue)

> **Status:** latest release <!-- generated:release -->v0.10.0 (2 Jan 2027)<!-- /generated:release -->, in production once its signed tag is approved; **owner setup and review pending.** Every module runs on the server (Next.js API routes on Supabase Postgres with row level security per company, Supabase Auth with MFA). The same app also builds as a demonstration on synthetic in-browser data. See [Project status](#project-status).

![Overview dashboard](docs/screenshots/01-overview.png)

---

## Table of contents

1. [Overview](#1-overview)
2. [Architecture](#2-architecture)
3. [Production setup](#3-production-setup)
4. [Roles and permissions](#4-roles-and-permissions)
5. [Module workflows](#5-module-workflows)
6. [Data protection and compliance notes](#6-data-protection-and-compliance-notes)
7. [Glossary](#7-glossary)
8. [Document history](#8-document-history)
- Appendices:
  - [A. Development and testing](#appendix-a-development-and-testing)
  - [B. Further documentation](#appendix-b-further-documentation)
  - [Maintainers, security reporting and licence](#maintainers-security-reporting-and-licence)

---

## 1. Overview

### What Selvara does

Compliance work usually lives in spreadsheets, shared drives and email. Selvara brings it into one workspace:

- **One control library, many frameworks.** Each control is mapped to the requirements of the standards and regulations in scope, so one piece of evidence supports several frameworks.
- **Readiness you can defend.** Framework readiness is computed requirement by requirement from the status of the mapped controls, not typed in.
- **Decisions with accountability.** Risk acceptance, policy approval, access grants, role changes, MFA resets and similar actions follow four-eyes rules: the person who asks is never the person who approves, and every step is logged.
- **External parties included.** Auditors get an engagement-scoped view, vendors answer assessments in an isolated portal, and customers see a managed Trust Center.
- **Third-party risk by tier.** Vendors are Critical, High, Medium or Low; the tier sets the question set and the reassessment cadence (6, 12, 24 and 36 months by default). With the custom vendor questions add-on, a company adds its own questions to every questionnaire it sends.
- **One place for each person's work.** My Work lists what is assigned to you and every approval you may decide now, the same in the production and demonstration builds.
- **Guided by role.** Every module, Your account and the Help centre have a guided tour. Risk Analysts, Members, auditors, vendors, Billing admins and Platform Support each get a variant written for what their role sees and does. Tours start on the first visit; Your account › Profile sets how often they start.

It is designed for **regulated sectors** (banks and financial institutions, critical-infrastructure operators and similar), where segregation of duties and defensible audit trails are mandatory.

| Audience | What they do in Selvara |
|---|---|
| CISOs and security leaders | Posture and framework readiness, risk decisions, board packs |
| Compliance, GRC and risk teams | Control library, framework mappings, risk register, policy lifecycle |
| Control, policy and risk owners | Attest controls, supply evidence, own policies and risks, work their task list |
| External auditors | Engagements, information requests, findings (engagement-scoped, read-only on records) |
| Procurement and third-party risk | Vendor assessments, certificates, questionnaires |
| Members (all staff) | Read and acknowledge policies, request access, manage account security; they land on My Work |
| Platform operators (SaaS provider) | Onboard companies, billing and rates, MFA resets under dual control |
| Vendors and customers (external) | Answer an assessment; browse a Trust Center |

### Modules

<!-- generated:module-index -->
- **Workspace › Overview:** [Overview](docs/guides/workflows/overview.md) · [My Work](docs/guides/workflows/work.md) · [Reports](docs/guides/workflows/reports.md)
- **Workspace › Assurance:** [Frameworks](docs/guides/workflows/frameworks.md) · [Controls & Tests](docs/guides/workflows/controls.md) · [Evidence](docs/guides/workflows/evidence.md) · [Policies](docs/guides/workflows/policies.md) · [Audits](docs/guides/workflows/audits.md) · [Issues](docs/guides/workflows/issues.md) · [Incidents](docs/guides/workflows/incidents.md)
- **Workspace › Internal risk:** [Risk Register](docs/guides/workflows/risk.md) · [People & Devices](docs/guides/workflows/people.md) · [Access](docs/guides/workflows/access.md) · [AI Governance](docs/guides/workflows/ai.md)
- **Workspace › External risk:** [Third Parties](docs/guides/workflows/vendors.md)
- **Workspace › Customer trust:** [Questionnaires](docs/guides/workflows/questionnaires.md) · [Commitments](docs/guides/workflows/commitments.md) · [Trust Center (admin)](docs/guides/workflows/trust.md)
- **External:** [Vendor portal](docs/guides/workflows/vendor-portal.md) · [Public Trust Center](docs/guides/workflows/trust-public.md)
- **Workspace › Settings:** [Team & Rules (users and company administration)](docs/guides/workflows/team.md) · [Integrations](docs/guides/workflows/integrations.md) · [Developers](docs/guides/workflows/api.md) · [AI Assistant](docs/guides/workflows/assistant.md) · [Billing & Invoices](docs/guides/workflows/billingws.md) · [Audit Logs (workspace)](docs/guides/workflows/auditlog.md) · [Security Controls](docs/guides/workflows/appsec.md)
- **Workspace and Admin Console:** [Records of Processing (RoPA)](docs/guides/workflows/ropa.md)
- **Every signed-in person:** [Your account (profile, security, out of office and delegation)](docs/guides/workflows/account.md) · [Help centre](docs/guides/workflows/help.md)
- **Admin Console:** [Customers & Usage](docs/guides/workflows/admin-customers.md) · [Billing (platform)](docs/guides/workflows/admin-billing.md) · [Exchange Rates & Tax](docs/guides/workflows/admin-rates.md) · [MFA Resets](docs/guides/workflows/admin-mfa.md) · [Audit Logs (platform)](docs/guides/workflows/admin-auditlog.md) · [Elevated Access](docs/guides/workflows/admin-elevation.md) · [Platform Security](docs/guides/workflows/admin-security.md)
<!-- /generated:module-index -->

Each link opens the module's workflow page (section 5). The full set of routes is in [Appendix A](#screens-and-routes).

### Tenancy model in one paragraph

Selvara is multi-tenant in **one Postgres database**: every company's rows carry its `tenant_id`, and row level security limits each request to the signed-in person's company. The server connects as `selvara_app`, a role that cannot bypass row level security, and sets the company and person for each transaction. A person can belong to several companies with one role in each; a session is bound to one company at a time, and switching is audited. Platform staff (the operator) are a separate kind of account with no access to company data except a read-only support session that the company has granted. A database (or schema) per tenant is a design option for a later version and is **not implemented**.

### Standards and frameworks covered

A catalogue of <!-- generated:framework-counts -->**25 standards, regulations and frameworks** with **1,878 modelled requirements**<!-- /generated:framework-counts --> and a shared control library mapped across them. "Covered" means a catalogue entry, requirement-level scoring from mapped controls, control mapping, N/A justification and a gap export. It does **not** mean certification, a regulator's acceptance or legal advice.

<!-- generated:framework-table -->
| Group | Frameworks (requirements modelled) |
|---|---|
| ISO / IEC | ISO/IEC 27001:2022 (123), ISO/IEC 27002:2022 (93), ISO/IEC 27701:2025 (8), ISO 22301:2019 (6), ISO/IEC 27005:2022 (6), ISO/IEC 42001:2023 (70), ISO/IEC 29100:2024 (24), ISO/IEC 30107-1:2023 (12) |
| NIST | NIST CSF 2.0 (106), NIST SP 800-207 (35), NIST SP 800-37 Rev. 2 (47), NIST SP 800-53 Rev. 5 (298) |
| Industry | SOC 2 Type II (11), PCI DSS v4.0.1 (10) |
| European Union | GDPR (12), EU AI Act (10), DORA (289), NIS2 Directive (52) |
| United Arab Emirates | UAE PDPL (8), DIFC Data Protection Law No. 5 of 2020 (DPL) (7), UAE Information Assurance Regulation v1.1 (188) |
| Saudi Arabia | SAMA Cyber Security Framework (CSF) v1.0 (8) |
| Pakistan | PECA 2016 (46), SBP Enterprise Technology Governance & Risk Management Framework (ETGRMF), BPRD Circular No. 05 of 2017 (60), Critical Telecom Data and Infrastructure Security Regulations (CTDISR), 2025 (349) |
<!-- /generated:framework-table -->

Depth is uneven (some entries are summaries), several reflect an earlier edition, requirement titles are paraphrased, and control mappings are **draft content for review by qualified compliance staff**. Details, sources and gaps: [`docs/architecture/FRAMEWORKS.md`](docs/architecture/FRAMEWORKS.md) and [`docs/architecture/FRAMEWORK_RECONCILIATION.md`](docs/architecture/FRAMEWORK_RECONCILIATION.md).

### Screenshots

All screenshots use synthetic data and were taken on 8 Dec 2026, except the two sign-in screens (25 Dec 2026). Most are from the demonstration build. Those marked *production* are from the production build (`NEXT_PUBLIC_API_MODE=http`), served by the real server code over the in-memory stores of the end-to-end test harness (`front-end/e2e/api`).

**Overview and your work**

| | |
|---|---|
| ![Overview](docs/screenshots/01-overview.png) **Overview:** compliance, risks, failing controls, next audit and a posture brief computed from the records | ![My Work](docs/screenshots/20-my-work.png) **My Work:** your tasks, decisions waiting and policies to acknowledge |
| ![Overview, dark theme](docs/screenshots/08-overview-dark.png) **Dark theme:** follows the system setting or the person's choice | ![Guided tour](docs/screenshots/21-guided-tour.png) **Guided tours:** a walkthrough of each page, with variants by role |

**Assurance**

| | |
|---|---|
| ![Frameworks](docs/screenshots/02-frameworks.png) **Frameworks:** readiness per framework, region and scope | ![Controls and tests](docs/screenshots/24-controls.png) **Controls & Tests:** one control library mapped across frameworks |
| ![Policies](docs/screenshots/06-policies.png) **Policies:** lifecycle, approvals queue and review dates | ![Audits](docs/screenshots/04-audit-engagement.png) **Audits:** engagements, findings, evidence requests |

**Risk**

| | |
|---|---|
| ![Risk register](docs/screenshots/03-risk-register.png) **Risk Register:** current and residual exposure, appetite, approvals | ![AI Governance](docs/screenshots/15-ai-governance.png) **AI Governance:** AI inventory, EU AI Act classification, guardrails |
| ![Third parties](docs/screenshots/22-third-parties.png) **Third Parties:** four tiers, overdue reviews, new vendor requests | ![Vendor portal](docs/screenshots/09-vendor-portal.png) **Vendor portal:** an isolated, MFA-protected questionnaire for the vendor |

**Customer trust**

| | |
|---|---|
| ![Trust Center](docs/screenshots/05-trust-center.png) **Trust Center:** what visitors see, documents on request | ![Questionnaires](docs/screenshots/23-questionnaires.png) **Questionnaires:** customer security questionnaires, answer library and knowledge base |

**Settings, account and help**

| | |
|---|---|
| ![Team and Rules](docs/screenshots/18-team-rules.png) **Team & Rules (production):** members, requests to join, roles, and the company's rules | ![Team approvals](docs/screenshots/19-team-approvals.png) **Team requests (production):** granting an admin or owner needs a second admin |
| ![Integrations](docs/screenshots/11-settings-integrations.png) **Integrations:** read-only connectors and sync health | ![Help centre](docs/screenshots/12-help-centre.png) **Help centre:** guides by topic and questions to Selvara support |
| ![Vendor rules](docs/screenshots/26-team-vendor-rules.png) **Vendor rules (production):** reassessment cadence by tier and the Critical onboarding count | ![Your account](docs/screenshots/17-your-account.png) **Your account › Security (production):** sign-in history, two-step verification, sessions, passkeys |
| ![Admin Console](docs/screenshots/25-admin-customers.png) **Admin Console:** customers and usage, read-only until elevated | |

**Sign-in (production)**

| | |
|---|---|
| ![Sign in](docs/screenshots/16-sign-in.png) **Sign in:** email first, request to join, no demo accounts; the figures beside the form are illustrative | ![Authenticator setup](docs/screenshots/10-authenticator-setup.png) **Authenticator setup:** two-step verification is required for every account |

### Project status

| Area | State |
|---|---|
| Front-end (all screens, roles, workflows) | Complete |
| Server (API, database, authentication, sessions, tenant isolation) | **Built**: every module ([production programme](docs/architecture/PRODUCTION_PROGRAMME.md)) |
| Segregation of duties | Enforced on the server and in the database; mirrored in the UI. Findings and fixes: [gap report](docs/rbac-gap-report.md) |
| Automated tests and CI/CD | Unit, database-isolation and end-to-end suites; security gates; staging previews; signed-tag releases |
| Production | Latest release <!-- generated:release -->v0.10.0 (2 Jan 2027)<!-- /generated:release -->, deployed by the signed-tag release once approved; what each release changes and needs is in the [CHANGELOG](CHANGELOG.md). Owner setup and review pending |
| Back-end v2 (redesign) | Design approved through an independent audit; readiness gate **No-Go** until budget, vendor facts, open decisions and legal assumptions are settled ([backend-v2](docs/architecture/backend-v2/README.md)) |

What production still needs: the owner setup in section 3 (production reviewer, platform super admins, the first company, an email provider, a separate staging database), the technical, security and management review, and the items listed as **Not implemented** in this guide and in the [gap report](docs/rbac-gap-report.md).

> **Compliance notice.** Framework mappings, requirement titles, scoring and generated reports are draft content. Outputs must be reviewed by qualified compliance, legal and risk personnel before reliance, filing or distribution. All data in this repository is synthetic.

---

## 2. Architecture

```mermaid
flowchart LR
    subgraph People
        U["Company members<br/>(browser)"]
        P["Platform staff<br/>(browser, passkey)"]
        X["Vendors and Trust Center visitors<br/>(no account)"]
    end
    subgraph Hosting["Hosting (Vercel)"]
        W["Next.js app<br/>pages and /api routes"]
        C["Daily cron<br/>/api/cron/purge (03:17 UTC)<br/>/api/cron/tick (04:07 UTC)"]
    end
    subgraph Supabase
        DB[("Postgres<br/>row level security per company<br/>hash-chained audit log")]
        AU["Auth<br/>passwords and TOTP"]
        ST["Storage<br/>private evidence bucket"]
    end
    M["Email provider"]
    O["Optional: payments, AI,<br/>GitHub, AWS, Entra, Google"]
    U --> W
    P --> W
    X --> W
    C --> W
    W -->|"selvara_app role,<br/>company set per transaction"| DB
    W --> AU
    W -->|"reads files, serves them after the record's checks"| ST
    W --> M
    W --> O
```

| Component | What it is |
|---|---|
| Web app | One Next.js 16 application (Pages Router, React 19, TypeScript) in `front-end/`. The browser code only mirrors the rules; the server enforces them. |
| Server API | Next.js API routes under `front-end/src/server`, one entry point (`src/pages/api/[...path].ts`). Every write is checked for the site's origin; every response passes a guard that strips credential fields. Without its required settings the API answers 503 and the demonstration is unaffected. |
| Database | Supabase Postgres. Migrations <!-- generated:migrations -->`supabase/migrations/0001` to `0053`<!-- /generated:migrations -->. Workspace records live in one generic table (`ws_records`, per company), platform records in `platform_records`. The server refuses to run on an older schema. |
| Authentication | Supabase Auth for passwords and TOTP; the sign-in page asks for the email first, then the company's single sign-on or the password; a company may allow a single-use emailed link in place of the password (off by default); passkeys (WebAuthn) for platform super admins, asked again to start every elevation; an authenticator app (TOTP) for vendor portal contacts after their emailed code; sessions in an HttpOnly, Secure, SameSite=Strict `__Host-` cookie. |
| File storage | One private Supabase Storage bucket. Paths start with the company's id; files are viewed and downloaded only through the server, after the same checks as their record, and each view and download is audited (no signed storage links; CONTROLS DATA-10). The platform's signed audit checkpoints are kept under `platform/audit-checkpoints/`, which no company path, signed link or removal reaches. |
| Background jobs | Two Vercel Cron jobs, both with `CRON_SECRET`. **The scheduler** (`/api/cron/tick`, daily at 04:07 UTC while the hosting plan allows daily jobs only, exception EX-11) runs inside each company: due and overdue tests, evidence validity, evidence requests, reviews and reminders for risks, policies, issues, vendors and AI systems, access that ends, contractors and suspended members, approval reminders, deadlines of incident notices. For the platform it re-checks domains and certificates, verifies every audit chain and checks that the day's signed checkpoint exists. A run starts no work after 45 seconds and the next one goes on where it stopped; section 3.10 says how to watch it. **The retention purge** (`/api/cron/purge`, daily at 03:17 UTC) is report-only for its first 30 days; switching deletion on needs two platform super admins. It also deletes companies whose approved closure has passed its 30-day export window (section 3.5), even while retention deletion is off, makes the day's signed audit checkpoint (section 2, LOG-05) and runs the evidence request reminders. The reminder job also has its own route (`/api/cron/reminders`, `CRON_SECRET`, safe hourly), for a scheduler outside Vercel (docs/guides/SUPABASE.md 4l). Agent schedules, integration syncs, automatic invoicing, rate refresh and email digests are **not implemented**. |
| Demonstration build | The same app built with `NEXT_PUBLIC_API_MODE=mock` runs on synthetic data in the browser, with demo accounts. It is not a security boundary. |

**Tenant routing.** There is no per-company domain. A person signs in once; the session carries their company and their role there, read again from the membership on every request. People join a company by its company code (an admin approves) or by an emailed invitation. External visitors reach a company's public Trust Center at `/trust/<company-code>` and the vendor portal at `/vendor-portal` with an emailed one-time code followed by an authenticator app code.

**Tamper-evident audit log.** Each company (and the platform) has its own SHA-256 hash chain in `audit_log`: every entry commits to the previous one, and a database trigger refuses any update or delete (append-only), for every role, Super Admin included. It has two narrow exceptions, each usable only inside one database function: redacting a person's details after an approved erasure, and deleting a closed company's own entries after its export window (section 3.5). Company admins can verify their chain and export SHA-256 evidence packages; platform staff verify the platform chain. Verification also compares the newest entry with the stored chain head, so removing the newest entries is detected (migration 0020). Every audit export, evidence package and engagement report records the chain head it was taken from; giving that head back to Verify proves the log still contains it, even if the chain was rewritten inside the database. Once a day the purge job also makes a **signed checkpoint**: the head of every chain, signed with an Ed25519 key that exists only in the hosting environment, stored outside the database in the private bucket and by email (migration 0023). Platform staff verify a checkpoint against every chain in Admin Console › Audit Logs; a company admin checks the company's own line under Chain integrity. Personal data in entries written since migration 0014 is committed through a salted hash, so an approved account erasure can remove a person's details without breaking the chain. Since migration 0024 an entry also names the record it is about, the person an approver acted for by delegation, and what changed field by field (people by id), all covered by the hash; each record's Activity tab shows these entries to the people who can see the whole record, and every record carries server-set created and modified stamps (migration 0025). Limit: entries newer than the latest checkpoint (up to a day) are protected only by the database; someone who can delete every stored checkpoint and every emailed copy, or who holds the signing key, defeats it; without the signing key no checkpoint is made (CONTROLS LOG-05).

---

## 3. Production setup

The step-by-step owner guide is [`docs/guides/SUPABASE.md`](docs/guides/SUPABASE.md); this section is the summary and checklist.

### 3.1 Prerequisites

| Item | Requirement |
|---|---|
| Runtime | Node.js 20.9 or newer (CI and releases use Node 22), npm |
| Database, auth, storage | A Supabase project per environment (staging and production). Production needs a paid plan: the free plan has no backups and pauses after inactivity |
| Hosting | A Vercel project, with the function region set next to the database; deployments come only from GitHub Actions |
| Email | An email provider for invitations, password resets and notices (`MAIL_PROVIDER=resend` is the one supported today), sending from a domain with SPF, DKIM and DMARC |
| DNS and TLS | A domain pointed at the hosting provider; HTTPS only (the session cookie is a `__Host-` cookie, which browsers accept only over HTTPS) |
| Source control | The GitHub repository with the `production` environment protected by a required reviewer, and signed release tags |

### 3.2 Environment variables

Server variables are set in the hosting provider's environment settings, per environment. Browser variables are build-time settings. Values below are placeholders.

| Name | Required | Purpose | Example placeholder | Secret |
|---|---|---|---|---|
| `NEXT_PUBLIC_API_MODE` | Yes (build) | `http` builds the production app; `mock` builds the demonstration. Production takes it from the GitHub environment variable `API_MODE` | `http` | N |
| `NEXT_PUBLIC_API_BASE_URL` | Yes for `http` | Base URL of the API; deployed builds use the same origin | `/api` | N |
| `SITE_URL` | Yes | The deployment's address: checked as the origin of every write and used as the passkey relying party | `https://grc.example.com` | N |
| `SUPABASE_URL` | Yes | Supabase project URL | `https://<project-ref>.supabase.co` | N |
| `SUPABASE_ANON_KEY` | Yes | Supabase public key (server use only) | `<SUPABASE_ANON_KEY>` | N (keep private) |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Supabase service key for the authentication tables | `<SUPABASE_SERVICE_ROLE_KEY>` | **Y** |
| `DATABASE_URL` | Yes | Postgres connection string for the `selvara_app` role through the transaction pooler | `postgres://selvara_app.<project-ref>:<DB_PASSWORD>@<DB_HOST>:6543/postgres` | **Y** |
| `DATABASE_CA_CERT` | Yes (remote database) | The database's CA certificate text, to verify TLS | `-----BEGIN CERTIFICATE-----…` | N |
| `SERVER_SECRET` | Yes | At least 32 random characters; seals sign-in tickets and keys HMACs | `<48 random bytes, base64>` | **Y** |
| `MATCH_KEY_SECRET` | Recommended | Keys the repeat-request match for requests to join; set once and keep | `<48 random bytes, base64>` | **Y** |
| `CRON_SECRET` | Yes in production | Bearer token for the scheduler, the daily purge job and the evidence request reminder job (at least 32 characters); without it none of them runs and `/api/system/jobs` answers 503 | `<48 random bytes, base64>` | **Y** |
| `AUDIT_CHECKPOINT_SIGNING_KEY` | Yes in production, for the daily jobs to report `ok` | Ed25519 private key (PKCS#8 PEM) the purge job signs the daily audit checkpoint with; one per environment ([SUPABASE.md](docs/guides/SUPABASE.md) 4j). Without it no checkpoint is made, and in production a daily job fails | `<contents of checkpoint-production.key>` | **Y** |
| `AUDIT_CHECKPOINT_PUBLIC_KEYS` | Yes in production, for the daily jobs to report `ok` | The public keys (SPKI PEM, one or more) that verify checkpoints, the signing key's included; keep old ones after a rotation | `-----BEGIN PUBLIC KEY-----…` | N |
| `AUDIT_CHECKPOINT_EMAIL` | Optional | Where a copy of each checkpoint is emailed (needs the mail settings) | `audit-archive@example.com` | N |
| `EVIDENCE_BUCKET` | Yes in production | Name of the private evidence bucket (no default). Without it no file can be stored and no audit checkpoint is made | `evidence` | N |
| `SCANNER_URL` | **Required before go-live** | Base https address of the malware scanner every upload is sent to before it is stored (`POST <url>/scan`, [SUPABASE.md](docs/guides/SUPABASE.md) 4k). Without it uploads are stored as "Not scanned" and `/api/system/ready` says `"scanner": "not configured"` | `https://scanner.example.com` | N |
| `SCANNER_API_KEY` | With `SCANNER_URL` | The scanner's bearer token; a `SCANNER_URL` without it refuses every upload (`"misconfigured"`) | `<SCANNER_API_KEY>` | **Y** |
| `SCANNER_TIMEOUT_MS` | Optional | How long to wait for a scan (1000 to 55000 ms, default 20000); longer refuses the upload | `20000` | N |
| `MAIL_PROVIDER`, `MAIL_FROM` | Optional (needed in practice) | Email provider and sender | `resend`, `GRC <no-reply@example.com>` | N |
| `MAIL_API_KEY` | Optional (needed in practice) | Email provider key | `<MAIL_API_KEY>` | **Y** |
| `SUPPORT_INBOX_EMAIL` | Optional | Where new help-centre questions are announced | `support@example.com` | N |
| `ANTHROPIC_API_KEY`, `SELVARA_AI_MODEL` | Optional | AI assistant and AI features; a default model is built in | `<ANTHROPIC_API_KEY>` | **Y** (key) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Optional | Card payments | `<STRIPE_SECRET_KEY>` | **Y** |
| `GITHUB_APP_*`, `AWS_INTEGRATION_*`, `ENTRA_CLIENT_*`, `GOOGLE_*` | Optional | Integrations, one group per provider ([SUPABASE.md](docs/guides/SUPABASE.md) 4f) | `<CLIENT_ID>`, `<PRIVATE_KEY>` | **Y** (secrets and keys) |

The full list with comments is [`front-end/.env.example`](front-end/.env.example) (names only, no values).

### 3.3 Secrets management

- Secrets live only in the hosting provider's environment settings (or a secrets manager feeding them), never in the repository, an image or a build log. The repository is scanned for secrets on every push.
- The deploy token reaches only the deploy step of the release workflow; the build runs without credentials.
- Generate random secrets with a tool such as `openssl rand -base64 48`; use hex for the database password (base64 characters break the connection string).
- Rotation is manual: set the new value, redeploy, then revoke the old one. Changing `MATCH_KEY_SECRET` forgets earlier rejected requests to join.
- `AUDIT_CHECKPOINT_SIGNING_KEY` is generated per environment with `openssl genpkey -algorithm ed25519` and never leaves the hosting environment (not in the database, the repository or a ticket). To rotate it, generate a new pair, add the new public key **in front of** the old one in `AUDIT_CHECKPOINT_PUBLIC_KEYS`, replace the private key, redeploy, and destroy the old private key; keep the old public key listed while its checkpoints are kept. On a suspected leak, rotate at once and treat checkpoints signed after the suspected time as unproven.

### 3.4 Database

- **One database per environment**, shared by all companies, with row level security per company (section 1). There are no per-tenant databases to migrate.
- **Migrations:** run <!-- generated:migrations -->`supabase/migrations/0001` to `0053`<!-- /generated:migrations --> in order (SQL editor, or `supabase db push`). A release that needs a new migration says so in its CHANGELOG deploy notes; run it **before** approving that release.
- **Schema check:** the server reads the schema version and answers 503 (`SCHEMA_OUTDATED`) if the database is older than it needs.
- **Least privilege:** the app connects as `selvara_app`, which cannot bypass row level security; platform writes to company data are refused by restrictive policies.
- **Connection pooling:** connect through the provider's transaction pooler (port 6543), as `selvara_app.<project-ref>`.

### 3.5 Company provisioning and de-provisioning

| Step | How (as built) |
|---|---|
| Create a company | Admin Console › Customers: an elevated platform super admin requests it and a second elevated super admin approves; the first company admin is invited by email (72 hours). Or, at bootstrap, `select public.bootstrap_company('<company-code>', '<Company name>', '<admin email>')`. |
| Second company admin | Through the app once a second admin exists; before that, `select public.add_company_admin('<company-code>', '<member email>')`. |
| Suspend / reactivate | Admin Console, four-eyes between two elevated super admins; refused while a closure is open. A suspended company's members lose access, its vendor portal answers "not available" (open sessions included), its public Trust Center and API keys are refused, and it is not invoiced or charged (issued invoices stay, corrections are still recorded); reactivating it restores all of it. |
| Suspend or resume a person | Team & Rules › Members › More actions › Suspend: one Company Admin, at once, with a reason; never themselves, the Company Owner or the last active admin. Every way into the company is refused and no work moves. Resuming someone with privileged access needs a second Company Admin. The identity provider cannot end a suspension. |
| Remove a person | People › Offboard (a privileged person needs a second admin or owner). Account erasure on request: Admin Console › Platform Security, four-eyes, completed after 14 days, and only once the person has left every company: a suspended member is offboarded first. |
| Close and delete a company at end of contract | Admin Console › Customers › Close company: an elevated super admin requests it with a reason and a ticket, a second elevated super admin approves. The company is suspended at once; for 30 days its admins and owners can still sign in to read and export, and an admin can place a legal hold, nothing else; two super admins can cancel in that time. A legal hold on any kind of the company's records refuses the closure and stops the deletion until it is released (migration 0047). Afterwards the daily purge job has the database delete the workspace, files, settings, memberships and audit chain (migration 0022); billing records and the company row are kept. During the window the vendor portal, the public Trust Center, Trust Center documents for members outside administration, the API keys and the webhooks answer "not available", billing stops (no new invoice or payment link; issued invoices are kept), and the company's admins and owners see a banner with the end of the window; cancelling the closure gives everything back. |

### 3.6 Build and deploy

1. **Pull request:** type-check, lint, unit and end-to-end tests, dependency and licence audits, CodeQL, secret scan, Trivy and a ZAP baseline. High and Critical findings block the merge.
2. **Staging:** move the `staging` branch forward to a commit on `main` (`git push origin <commit>:refs/heads/staging`). The gates run again, then two previews deploy: *Staging demo* and *Staging live* (production build on the staging database).
3. **Production:** merge the version bump, then push a **signed tag** `vX.Y.Z` on that commit. The workflow verifies the signature and the version, runs the gates, and waits for approval in the protected `production` environment. Each build produces an SBOM and a checksum.
4. **Downtime:** a deployment switches over atomically at the hosting provider. There is no automated migration step: apply migrations first (they are written to be compatible with the running version), then approve.

Details: [`docs/security/PIPELINE.md`](docs/security/PIPELINE.md).

### 3.7 First-run bootstrap

1. Run the migrations (3.4) and set the variables (3.2). Check `GET /api/system/ready` answers `{"ready":true}`.
2. **Platform super admins (two):** create each in Supabase Auth (auto-confirmed), insert a `profiles` row and a `platform_staff` row with role `super` (SQL in [SUPABASE.md](docs/guides/SUPABASE.md) section 5). Each adds a passkey at first sign-in; the same passkey is needed to start every elevation, with no fallback. Two are needed for every four-eyes action in the Admin Console.
3. **First company and its admin:** through the Admin Console (two super admins), or `bootstrap_company` for a profile created as in step 2 but without the `platform_staff` row. Platform staff can never be company members.
4. **Second company admin:** as in 3.5, so the company's four-eyes rules can work.

### 3.8 Email, sign-in, MFA and sessions

| Setting | As built |
|---|---|
| Email | Invitations and first-admin links are sent only by email. Without an email provider they are not delivered. |
| SSO (SAML, OIDC), SCIM | **Built, draft for security review** (SSO phases S1 to S6): verified domains, OpenID Connect and SAML 2.0 (through Supabase Auth) on Professional and Enterprise, requiring single sign-on with break-glass admins, SCIM 2.0 users and groups. Not yet tested against real identity providers (docs/architecture/SSO_SCIM_PLAN.md section 10). |
| Sign-in links by email | Off by default. A company turns them on in its governance settings (a reason and a second admin; not available on the Regulated plan). A single-use link, valid 15 minutes, replaces the password only: the authenticator code or passkey is still required. Never for Company Admins or platform staff. Needs the email provider. Draft for security review ([CONTROLS](docs/security/CONTROLS.md) AUTH-30). |
| MFA | Mandatory for everyone and not a company setting: an authenticator app (TOTP, at most two per person, ten recovery codes) for company members and platform support; an authenticator app (ten recovery codes) for vendor portal contacts, which a company admin and a second admin or owner can reset (Vendors › Vendor portal contacts) when a contact lost both the app and the codes; a passkey for platform super admins. Enable TOTP in Supabase Auth; turn phone factors off. |
| Sessions | 15 minutes idle for Company Admins and platform staff, 30 minutes for everyone else, 12 hours at most; sensitive changes ask for the password again within 5 minutes. **Approving a privileged request,** changing a role or a duty, and applying a change held from the identity provider (SCIM) each ask for a fresh confirmation, for that one request or change: a passkey, or the password and an unused authenticator code. People who sign in with single sign-on need an authenticator app or a passkey in Selvara for it ([SSO_SETUP.md](docs/guides/SSO_SETUP.md) section 5). Sign-out ends the server session and clears the site's storage. |
| Sign-in protection | Per-company lockout preset (Standard, Strict, PCI DSS v4 or Custom), a proof-of-work check after failures, and network-address blocking that escalates up to 24 hours. |
| Passwords | 12 to 72 characters and at most 72 bytes (Supabase Auth's limit), no composition rules, common-password list. Breached passwords are **not refused yet**: Supabase leaked-password protection (Pro plan) provides that check and is switched on before go-live ([SUPABASE.md](docs/guides/SUPABASE.md) section 6; gap report GAP-075). Selvara already answers its refusal on join, invitation, reset and change. |

### 3.9 Backups and restore

| Item | As built |
|---|---|
| Backups | The database provider's backups (paid plan). Policy: keep at most 35 days ([`docs/security/DATA_RETENTION.md`](docs/security/DATA_RETENTION.md)); the provider setting is still to be confirmed. Storage objects follow the provider's own durability. |
| RPO / RTO | **RPO** (data that can be lost): **24 hours** with the provider's daily backups, which is the current setup; **about 2 minutes** once point-in-time recovery (PITR) is enabled on the production project, the lowest the setup allows (a paid add-on: enable it before the first company). Uploaded files are in the provider's storage, outside database backups. **RTO** (time to recover): target **4 hours**, following the restore test below; confirm it with a timed restore test and record the measured time. |
| Restore one company | **Not implemented**: all companies share one database, so a restore is of the whole database. |
| Restore test (procedure) | Restore the latest backup into a **separate** project; point a staging deployment at it; check `/api/system/ready`; verify the platform chain (Admin Console › Audit Logs) and one company's chain (Settings › Audit Logs › Verify); run the purge job in report-only mode before any restored data is used, so data deleted after the backup is removed again. Record the time taken against the RTO. |

### 3.10 Logging, monitoring and health checks

- **Health:** `GET /api/system/ready` answers `{"ready":true, "scanner": ...}` when the database is reachable and its schema is current; 503 otherwise. `scanner` is `configured`, `not configured` or `misconfigured` (malware scanning of uploads, CONTROLS DATA-09); it never makes the app not ready, so check it yourself after a production deploy. Each upload without a scanner logs one `upload.scan.skipped` warning.
- **Scheduled jobs:** `GET /api/system/jobs` answers 200 `ok`, or 503 `late` (the daily jobs last completed 26 hours ago or more), `failed` (a failed job, no time for every company, or a run that was stopped before it finished) or `never run`, and nothing else. Point an outside monitor at it. A run stops starting work after 45 seconds and the next one goes on where it stopped. Admin Console › Platform Security shows the last run, the failed jobs and how many companies were left. Production reports `ok` only with the audit checkpoint's keys, the bucket and `CRON_SECRET` set (3.2). Missing mail settings do not fail a job.
- **Logs:** server errors write one structured `api.error` line to the hosting provider's function log (route pattern, failing step and provider code, never values); refused sign-ins write `auth.sign-in.refused` with a reason, never the email address. A purge run without the checkpoint signing key writes one `audit.checkpoint.skipped` warning; readiness is unaffected, but in production the day's checkpoint job fails.
- **Audit logs:** each company's log (Settings › Audit Logs) and the platform log (Admin Console) record who did what; CSP violation reports are stored and shown in Admin Console › Platform Security.
- **Alerting:** every active platform super admin is told, by email and in the app, when a scheduled run has a failed job or no time for every company. No other alerting is built into the product. Use the hosting and database providers' alerts on 5xx rates, the readiness check and `GET /api/system/jobs`, and on `audit.checkpoint.skipped` or a missing day in Admin Console › Audit Logs › Checkpoints.

### 3.11 Security hardening checklist

| Area | Status |
|---|---|
| TLS | HTTPS only through the hosting provider; `__Host-` session cookie. HSTS is sent by the application on every response (`Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, two years, in `front-end/next.config.js`) and checked on every staging and production deploy (`.github/scripts/smoke-headers.sh` requires at least a year, includeSubDomains and preload). `preload` is set because every subdomain is HTTPS-only (owner's decision, 30 Nov 2026); for browsers to preload it, the owner submits the production domain at hstspreload.org. Removal from the list takes months, so every subdomain must stay HTTPS-only. |
| Security headers | Content-Security-Policy (no inline script), X-Frame-Options `DENY`, Referrer-Policy, Permissions-Policy, Cross-Origin-Opener-Policy and Cross-Origin-Resource-Policy (`front-end/next.config.js`). |
| CORS | Same origin only; every write must come from `SITE_URL` (cross-site writes are refused). |
| Rate limiting | A general limit on every API request, per session when signed in (600 reads and 120 writes a minute) and per network address otherwise (300 and 60): above it the server answers 429 with `Retry-After` (migration 0019, an atomic counter in the database; people behind one company network are not limited together). Stricter limits per action on top: sign-in lockout, network-address blocking, requests to join, password resets, codes, the Trust Center, the vendor portal and evidence packages. The key-authenticated company API has its own limit per key and hour. |
| File uploads | One server check for every upload (`front-end/src/server/upload`, CONTROLS DATA-09): safe file names (no path, control, bidirectional or zero-width characters, no blocked inner extension such as `invoice.pdf.exe`), an allow-list per place (documents, spreadsheets, presentations and email everywhere; PNG and JPEG pictures on evidence only; Markdown and JSON no longer accepted), 4 MB per file or less if the company lowers it, content that must match the extension, macros, scripts, embedded objects and encryption refused (emails and Outlook messages: every attachment checked the same way), pictures decoded and saved again without metadata, the EICAR test file refused, private storage under random names, viewed and downloaded only through the server, after the same checks as their record (no signed storage links). **Malware signature scanning:** every upload goes to the owner's scanner before it is stored once `SCANNER_URL` and `SCANNER_API_KEY` are set; **required before go-live** ([SUPABASE.md](docs/guides/SUPABASE.md) 4k). Until then files are stored as "Not scanned" and `/api/system/ready` reports `"scanner": "not configured"`. |
| Dependency scanning | `npm audit`, OSV, dependency review, Trivy and licence policy in CI; Dependabot. |
| Database | Least-privilege `selvara_app` role bound by row level security; append-only audit log; a signed daily checkpoint of every audit chain kept outside the database (set `AUDIT_CHECKPOINT_SIGNING_KEY` and `AUDIT_CHECKPOINT_PUBLIC_KEYS`). |
| Secrets | Never in the repository; secret scanning in CI; response guard strips credential fields. |
| Review | All generated code, configuration and security controls need technical, security and management review before reliance. |

### 3.12 Upgrade and rollback

- **Upgrade:** read the release's CHANGELOG deploy notes; run any new migration in each environment; move staging forward and check it; push the signed tag; approve.
- **Rollback:** promote the previous deployment in the hosting provider, or release a new patch. Migrations are forward only: a previous version runs on a newer schema only if the migration was additive, which the deploy notes state.
- Never delete or move a release tag (a ruleset prevents it).

### 3.13 Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `/api/...` answers 503 "The server is not configured." | A required variable (3.2) is missing for this environment, or the deployment predates it: set it and redeploy. |
| `/api/system/ready` answers 503 "The database is not ready." | See the `api.error` line: wrong pooler host or user (`selvara_app.<project-ref>`), wrong password, wrong CA certificate, or `SCHEMA_OUTDATED` (run the missing migrations). |
| 403 "Cross-site request refused." | The request's origin differs from `SITE_URL`. |
| Sign-in says the email or password is incorrect for a known account | Check `auth.sign-in.refused` in the logs: no profile, a password set elsewhere, an unconfirmed email, or a key from the other project. |
| 409 "not an active member of any company" | The person has no active membership: create the company (3.5) or approve their request to join. |
| Invitations or password resets never arrive | No email provider configured (3.8), or the sending domain lacks SPF, DKIM or DMARC. |

More cases: [SUPABASE.md](docs/guides/SUPABASE.md), "Troubleshooting".

---

## 4. Roles and permissions

### Roles in the code

| Role (code id) | Scope | Typically held by | How it is assigned | Can be combined |
|---|---|---|---|---|
| Platform Super Admin (`super`) | Platform (Admin Console) | The operator's senior staff | Database insert into `platform_staff`; passkey at first sign-in | One platform role per person; never a company member |
| Platform Support (`support`) | Platform, read-mostly | The operator's support staff | As above, role `support` | As above |
| Company Admin (`admin`) | Company | The customer's administrators | First admin at company creation; later by invitation or role change approved by a second admin; at least one admin always remains | One role per company membership; a person may hold different roles in different companies |
| Process Owner (`owner`) | Company | Compliance leads, control and policy owners | Invitation or role change approved by a second admin | As above |
| Risk Analyst (`analyst`) | Company | Risk and GRC analysts | Invitation or role change (at once) | As above |
| Member (`employee`) | Company | All staff | Approved request to join (default), invitation or role change | As above |
| External Auditor (`auditor`) | Company, limited to engagements management grants, until the grant expires | Audit firms | Invitation or role change, then engagement access | As above |
| Vendor Contact (`vendor`) | Only the questionnaires sent to them | Suppliers | Invitation or role change; also account-less portal visitors | As above |
| Trust Center Visitor (`viewer`) | Trust Center only | Customers | Allowed by the database but not assignable in the app | As above |
| Billing admin (`billing`) | Billing & Invoices, My Work, the Help centre and their own account only (lands on Billing & Invoices) | Finance or accounts payable staff | Invitation or role change approved by a second admin (owner decision 2026-12-06, migration 0033); taken away at once to a non-privileged role | As above |

Platform staff never see company data, except a **read-only support session** (members, sign-in setting and audit log only) during a support grant the company's admin gave (at most 8 hours; a session at most 60 minutes). Every Admin Console change needs a live **elevation** (reason, ticket, a fresh passkey confirmation, at most 60 minutes), and the sensitive ones a second super admin.

**Rules about one record**, shown as conditions (⚠️) in the tables rather than as roles: risk owner; control owner; policy owner, approver and last editor; evidence collector and contributors; issue owner; questionnaire author; Trust Center document editor; a named approver's 1 to 14 day delegation. The common rule: nobody approves their own request, their own edit or a request about themselves.

**External people without an account:** vendor-portal visitors and Trust Center visitors prove an email address with a one-time code (15 minutes idle, 8 hours at most, one company and one purpose); vendor-portal visitors then give an authenticator app code before any questionnaire opens. Anonymous visitors see only what a company publishes.

### Compared with a reference role model

| Reference role | In the code | Fit |
|---|---|---|
| Platform Super Admin | `super` | Exact, and stricter (passkey, elevation, four-eyes, no workspace access) |
| Tenant Owner | Company Admin as a designation: each company has one Company Owner and may have a deputy, both Company Admins, and ownership can be transferred. Billing is for the Company Admin and the Billing admin | Close |
| Tenant Admin | Company Admin | Exact |
| Compliance Manager | Process Owner | Coarser (one role for controls, policies and risks) |
| Risk Manager | Risk Analyst (accepts up to Medium) with Company Admin | Coarser |
| Risk Owner / Control Owner | the record's owner field | Exact as a record rule; acting on a control also needs the Admin or Owner role |
| Contributor | Risk Analyst and Member | Coarser (no per-record contributor grant) |
| Internal / External Auditor | External Auditor | External exact; no internal auditor role |
| Viewer (read-only) | none (`viewer` is the Trust Center role) | Missing |
| Vendor Contact | `vendor`, and portal visitors | Exact |
| Public Visitor | anonymous and verified Trust Center visitors | Exact |

### Who can open each module

✅ allowed · ⚠️ conditional · ❌ denied · N/I not implemented. This is the "View (list)" row of each module; the full matrix has every action.

<!-- generated:module-access -->
| Module | Super Admin | Support | Company Admin | Owner | Risk Analyst | Member | Auditor | Vendor | Visitor | Billing admin |
|---|---|---|---|---|---|---|---|---|---|---|
| [Overview](docs/guides/workflows/overview.md) | ❌ | ❌ | ✅ | ✅ | ⚠️ | ⚠️ | ⚠️ | ❌ | ❌ | ❌ |
| [My Work](docs/guides/workflows/work.md) | ❌ | ❌ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ❌ | ❌ | ❌ | ⚠️ |
| [Reports](docs/guides/workflows/reports.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Frameworks](docs/guides/workflows/frameworks.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ⚠️ | ❌ | ❌ | ❌ |
| [Controls & Tests](docs/guides/workflows/controls.md) | ❌ | ❌ | ✅ | ✅ | ✅ | ❌ | ⚠️ | ❌ | ❌ | ❌ |
| [Evidence](docs/guides/workflows/evidence.md) | ❌ | ❌ | ✅ | ✅ | ✅ | ❌ | ⚠️ | ❌ | ❌ | ❌ |
| [Policies](docs/guides/workflows/policies.md) | ❌ | ❌ | ✅ | ✅ | ⚠️ | ✅ | ⚠️ | ❌ | ❌ | ❌ |
| [Audits](docs/guides/workflows/audits.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ⚠️ | ❌ | ❌ | ❌ |
| [Issues](docs/guides/workflows/issues.md) | ❌ | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Incidents](docs/guides/workflows/incidents.md) | ❌ | ❌ | ✅ | ⚠️ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Risk Register](docs/guides/workflows/risk.md) | ❌ | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [People & Devices](docs/guides/workflows/people.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Access](docs/guides/workflows/access.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ⚠️ | ❌ | ❌ | ❌ | ❌ |
| [AI Governance](docs/guides/workflows/ai.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Third Parties](docs/guides/workflows/vendors.md) | ❌ | ❌ | ✅ | ✅ | ⚠️ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Questionnaires](docs/guides/workflows/questionnaires.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ⚠️ | ❌ | ⚠️ | ❌ | ❌ |
| [Vendor portal](docs/guides/workflows/vendor-portal.md) | ❌ | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ | ⚠️ | ❌ | ❌ |
| [Commitments](docs/guides/workflows/commitments.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Trust Center (admin)](docs/guides/workflows/trust.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ⚠️ | ⚠️ | ❌ |
| [Public Trust Center](docs/guides/workflows/trust-public.md) | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ |
| [Team & Rules (users and company administration)](docs/guides/workflows/team.md) | ⚠️ | ⚠️ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Integrations](docs/guides/workflows/integrations.md) | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Developers](docs/guides/workflows/api.md) | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [AI Assistant](docs/guides/workflows/assistant.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Billing & Invoices](docs/guides/workflows/billingws.md) | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |
| [Audit Logs (workspace)](docs/guides/workflows/auditlog.md) | ⚠️ | ⚠️ | ✅ | ❌ | ❌ | ❌ | ⚠️ | ❌ | ❌ | ❌ |
| [Records of Processing (RoPA)](docs/guides/workflows/ropa.md) | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Security Controls](docs/guides/workflows/appsec.md) | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ |
| [Your account (profile, security, out of office and delegation)](docs/guides/workflows/account.md) | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ |
| [Help centre](docs/guides/workflows/help.md) | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ |
| [Customers & Usage](docs/guides/workflows/admin-customers.md) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Billing (platform)](docs/guides/workflows/admin-billing.md) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Exchange Rates & Tax](docs/guides/workflows/admin-rates.md) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [MFA Resets](docs/guides/workflows/admin-mfa.md) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Audit Logs (platform)](docs/guides/workflows/admin-auditlog.md) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Elevated Access](docs/guides/workflows/admin-elevation.md) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| [Platform Security](docs/guides/workflows/admin-security.md) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
<!-- /generated:module-access -->

**The consolidated matrix** (every module and action): [`docs/rbac-matrix.md`](docs/rbac-matrix.md), with a [CSV copy](docs/rbac-matrix.csv) for audit use. Where each rule is enforced, file and line: [`docs/rbac-source-map.md`](docs/rbac-source-map.md). Findings: [`docs/rbac-gap-report.md`](docs/rbac-gap-report.md). The segregation-of-duties contract: [`docs/security/SOD_MATRIX.md`](docs/security/SOD_MATRIX.md).

---

## 5. Module workflows

Each module has its own page in [`docs/guides/workflows/`](docs/guides/workflows/README.md), written to stand alone: purpose, key objects and owners, lifecycle states with a state diagram, the step-by-step workflow, the permission table for the 10 roles, approval and segregation-of-duties rules, delete and retention rules, notifications, audit log events, edge cases (owner leaves, role downgraded, reassignment, plan limits, rejected uploads), the module's own questions and its known gaps. The permission tables are the module's rows of the consolidated matrix, generated from the same data, so they always agree.

Start with the module you use, from the list in [section 1](#modules) or the [workflow index](docs/guides/workflows/README.md).

---

## 6. Data protection and compliance notes

This section states what the product supports. It does not claim compliance with any law; that depends on how a customer configures and uses it and needs review by qualified legal and compliance staff.

| Topic | What the product supports | Not implemented or open |
|---|---|---|
| Data residency | One database and one storage bucket per deployment, in the region the operator chooses; server functions run in a region chosen next to the database. | Per-company region choice |
| Retention | A retention schedule with minimums per kind of record; each company can lengthen periods at once and shorten them only with a second admin; legal holds stop deletion of a kind, and the closure of the company; a daily purge job (report-only for its first 30 days). Approved evidence deletion respects the retention minimum, except an item uploaded in error (within 30 days, second admin). Policy: [`DATA_RETENTION.md`](docs/security/DATA_RETENTION.md) | — |
| Records of processing (RoPA) | Each company keeps its own register of processing activities: a Company Admin drafts a version, a second admin approves it, and each activity says whether the company is controller, joint controller or processor. Filtered and exported by role; audit events are tagged to activities. | — |
| Data subject requests | Erasure: requested through support, four-eyes between platform super admins, completed after 14 days; the account is deleted, the profile pseudonymised and personal data in audit entries redacted without breaking the chain. | Self-service access or portability export. End-of-contract deletion is built (section 3.5); the customer's written confirmation is still sent by a person |
| Security of processing | MFA for everyone, row level security per company, least-privilege database role, append-only hash-chained audit logs, four-eyes approvals, response guard, upload checks, malware scanning of uploads once the owner's scanner is configured | Scanner configured in production (go-live item); single sign-on and SCIM are built, draft for security review (3.8) |
| Breach and incident handling | The Incidents module follows an incident from the report to its closing review, records who decided whether it is a personal data breach and why, and counts the deadlines of the company's own confirmed rules, with reminders (drafts for compliance and legal review); audit logs support investigation. | Automatic breach notification: Selvara sends no notice, people record what they sent |

**UK GDPR** (and EU GDPR): the features above support accountability (audit logs, RoPA register), security of processing, erasure and retention. Access and portability requests, and the operator's own RoPA, need manual processes today.

**UAE PDPL and DIFC DPL:** the same features apply; both are in the framework catalogue for gap assessment. Regional hosting must be chosen by the operator if required.

**Pakistan:** the catalogue covers PECA 2016, SBP ETGRMF and PTA CTDISR for assessment. Check which personal-data rules apply at the time of use.

---

## 7. Glossary

| Term | Meaning |
|---|---|
| Company (tenant) | One customer organisation; its data is separated from every other company's by row level security. |
| Company code | The short public code people type to ask to join a company. |
| Platform staff | The operator's Super Admins and Support; never members of a company. |
| Elevation | A time-limited (at most 60 minutes) privileged session a Super Admin starts, with a reason, a ticket and a fresh passkey confirmation, before any Admin Console change. |
| Support grant / support session | A company admin's time-limited permission (at most 8 hours) for platform staff to read members, the sign-in setting and the audit log; the session (at most 60 minutes) is when they do. |
| Four-eyes | A change that needs a second, different person to approve it. |
| Segregation of duties | The rule that the person who does something is not the person who approves it. |
| Last editor | The person who last changed a record; excluded from approving it. |
| Legal hold | A company setting that stops all deletion of a kind of record, and the closure of the company, until a different admin approves its release. |
| Hash chain | Audit entries that each include the hash of the previous one, so a change or removal is detectable. |
| RoPA | Record of Processing Activities (GDPR Art. 30). |
| Demonstration build | The app built on synthetic in-browser data with demo accounts; not a security boundary. |
| ✅ ⚠️ ❌ N/I | Allowed, conditional, denied, not implemented (permission tables). |

---

## 8. Document history

| Date | Version | Change |
|---|---|---|
| 2027-01-02 | v0.10.0 | Incidents have a module of their own: reporting by everybody in the company, triage to a closing review that a second person approves, the decision whether an incident is a personal data breach, the company's own notification rules with deadlines and reminders, and restricted incidents. The incident clock in Commitments moves there. One migration (0053): the server needs schema 53 |
| 2026-12-30 | v0.9.0 | Daily work from end-to-end testing of every role: requests, decisions, dates and questions reach the people concerned and are listed in My Work, resets that nobody else in a company could approve are decided by Selvara platform staff, external auditors read only the outcome of control exceptions, text typed during a save stays, and guides and messages state the rules in force. One migration (0052): the server needs schema 52 |
| 2026-12-29 | v0.8.0 | Security and control fixes from end-to-end testing of every role: password recovery and the reset of a company's only admin, single sign-on required for everyone and paused with the plan, two-step control tests and the hand-over of earlier audit work, emergency policy changes one at a time, delegations and support sessions that end with the right behind them. One migration (0051): the server needs schema 51 |
| 2026-12-29 | v0.7.2 | The first fixes from end-to-end testing of every role: entering another company from a single sign-on session, two-step resets for people in several companies, risk acceptances, emergency policy changes, vendors raised to Critical, report packs, vendor questionnaires, the Internal Auditor and Risk Committee duties, and saving from several tabs; dependency updates (#332). One migration (0050): the server needs schema 50 |
| 2026-12-27 | v0.7.1 | SCIM: a deleted person can be created again, an explicit `active: false` ends a member's access, and a group can be mapped again (#329); Trust Center: a member can subscribe again after unsubscribing. No migration |
| 2026-12-26 | v0.7.0 | Assurance and governance fixes BP-001 to BP-011 (#325); evidence, people, vendor, questionnaire, Trust Center and platform follow-ups BP-013 to BP-039, among them suspending a member, the confirmation for privileged approvals and the daily audit chain check (#327); the owner's decisions recorded (#326); the fixes of the release review. Three migrations (0047 to 0049): the server needs schema 49. |
| 2026-12-25 | v0.6.0 | Sign-in page redesign, email-first sign-in, sign-in links by email (off by default) and invitation details (#317, #319); a wide-screen crash of the Audit log fixed before release; tables share spare room by need (#314); phone layout and accessibility fixes (#318, #322); a signed-in person no longer left on the sign-in form (#310); typography standard SEL-TYP-001 2.1.0 to 2.3.0 (#312, #315, #316); the admin bypass narrowed under EX-01 (#320, #321); `next` 16.5.1 and development dependencies (#288); documentation (#311, #313, #323). One migration: the server needs schema 46. |
| 2026-12-23 | v0.5.0 | Company Owner and deputy, governance settings, duties and the role journeys rules (#285, #286, #289); single sign-on (OpenID Connect, SAML) and SCIM provisioning (#285, #286); the scheduler (#285, #292); typography standard SEL-TYP-001 2.0.1 (#290 to #303); the owner's interface review (#304, #306); pipeline hardening under EX-04 (#297 to #302). Twelve migrations: the server needs schema 45. |
| 2026-12-15 | v0.4.21 | A signed-in browser that opens the sign-in page directly goes on to its start page instead of starting a second session (#283); `next` 16.5.0, `@supabase/supabase-js` 2.120.0, `@playwright/test` 1.65.2, `eslint-config-next` 16.5.0 and `actions/setup-node` 7.2.0 (#279, #280, #281); back-end v2 gate re-assessment and the EX-04 record (documentation, #278, #282). No migration (schema 33). |
| 2026-12-08 | v0.4.20 | Ships v0.4.19, which was never tagged. Custom vendor questions as a paid add-on (#263, #264); guided tours refreshed for every module, with variants by role (#265, #266); the demonstration enforces the production rules and lists the same My Work items (#267, #268, #269); server functions pinned to Frankfurt (#270); README and screenshots refreshed (#271); back-end v2 decisions OD-27 to OD-32 recorded (#272). Schema 33, no new migration. |
| 2026-12-07 | v0.4.19 | Not tagged; shipped in v0.4.20. The owner's evening answers of 2026-12-06 carried out: a Billing admin role, granted with a second admin (#257); questionnaires sent only when every question is answered or N/A with a note, and mandatory questions (#259); four vendor tiers, a reassessment cadence by tier, the Critical onboarding count and question sets by tier (#260); a policy approval window a Company Admin sets, and the spec boards' policy status names (#261); the answers recorded (#256). Schema 33 (migration 0033). |
| 2026-12-07 | v0.4.18 | Twenty-nine Low findings fixed, so every Low finding is closed: what runs out is recorded and vendor views are audited (#229, #231); the platform log, RoPA register and evidence packages from the server (#230); a passkey instead of the code for everyone (#232); owners update what they own from My Work (#233); risk acceptance with an Expired status (#234); test result times, AI reclassification and policy acknowledgement counts (#235); vendor questionnaires cancelled or given another contact (#236); another approver for an approved policy and auditor access revoked (#237); Trust Center notices, findings that follow their issue and library answer edits (#238); the customer-data question for vendors and company email domains verified by a second admin (#239); a new first admin for a company left without one, support sessions that never read workspace records and redaction kept to the person's companies (#240, #245). The owner's decisions of 2026-12-06: policy approvals through the approvals queue (#250), assigned auditors (#249), a field-level diff for staged risk imports (#248), a second approver for every void and for platform exports (#247), clearer risk labels, compliance bands and the Member role (#246), and the owner path in the demonstration (#244). CI runs the database tests on Postgres 17 (#241); PDF.js 6 and other dependency updates (#251 to #255). Schema 32 (migrations 0030 to 0032). |
| 2026-12-04 | v0.4.17 | Twenty Low findings fixed: production screens offer only what the server allows (#221); exports and reads stay in scope (#222); Risk Analysts review evidence and Owners decide AI Assistant requests (#223); a Company Admin shares one period of the audit log with an engagement's auditor (#224); trusted office networks per company, approved by a second admin (#225); each company keeps its own RoPA register with approved versions (#226). Schema 29 (migration 0029). |
| 2026-12-04 | v0.4.16 | A password Supabase Auth refuses as breached is answered instead of failing: a reset or a change says why, a request to join or an invitation is told by email (GAP-075 groundwork; the check itself is Supabase leaked-password protection, switched on before go-live) (#219); passwords are at most 72 bytes, Supabase Auth's limit (#219); the production sign-in page says why after a reload on an ended session (#216); the findings fixed in v0.4.15 name their release (#218). Schema 28. |
| 2026-12-03 | v0.4.15 | One database connection per unit of work: offboarding completes in production, and an approved MFA reset with email set up no longer waits on its company's audit chain, in the workspace and the Admin Console (#206, #215); the remaining checks read every record (#207; GAP-109 to GAP-114); paging phase 2: a query route that reads a list a page at a time, and exports that are whole or refused, never cut (#210, #211); the PII blocker checks every name, up to 50,000 (#213); a policy is read in the viewer before it is acknowledged or decided on, with remarks and concerns (WS6, #208, #214); one select everywhere (WS8, #209); the demo's sign-in page says why on a session that has already ended (#212). Schema 28. |
| 2026-12-03 | v0.4.14 | Your account in Settings with Profile, Security and Out of office & delegation sections, and My Work down to Tasks and Policies; a short "Your session ended" message with the session rules under Security; delegation needs a fresh step-up to start, extend or end, can be extended within 14 days, shows banners to both sides, tells the delegate and the other admins and owners in the app and by email, and every action taken under it reads "X on behalf of Y" in the audit log (WS1, #204). Schema 27. |
| 2026-12-03 | v0.4.13 | A tab opened before a release reloads once instead of showing "This page didn't load", a bounded post-deploy sweep, no export-check retry loop, and a production-mode test of every module (#200); capped-list logging, module response sizes and a guard on full-list reads (paging phase 0, #201); the remaining rules and sweeps read every record they need (paging phase 1b, #202; GAP-100 to GAP-108). Schema 27. |
| 2026-12-03 | v0.4.12 | Per-company step-up setting for exports and exports for every remaining workspace table (WS3, #194, #195); exports with secret-looking values refused for a company admin's review, and a warning when an export is cut (#196); four-eyes requests looked up by id, and risk import, privileged-access checks, offboarding and agent track records reading every record they need past the list limit (#197, #198; GAP-094 to GAP-099). Schema 27. |
| 2026-12-02 | v0.4.11 | One server-built, audited Export per table, with step-up for sensitive data and approved bulk actions only (WS3, #188); no destructive removal of evidence files, and the purge covers earlier versions (WS10, #189); the notification bell in production and evidence requests with reminders and Overdue (WS4, #190, #191); one count of what is waiting in My Work (WS9, #191); External Auditor requests, co-requesters and engagement-level requests (#192). Schema 27. |
| 2026-12-02 | v0.4.10 | One upload check for every upload with malware scanning through the owner's scanner (WS5, #182); View and Download for every attachment through one authorised endpoint, with a PDF viewer (WS2, #183); signed daily audit checkpoint kept outside the database (LOG-05, #180); vendor authenticator reset, suspended and closing companies stop the vendor portal and billing (#181); structured audit entries, server record stamps, each record's Activity tab and times in the reader's time zone (WS7, #184, #185); patched `ws` and `tar` in the deploy tooling (#186). Schema 25. |
| 2026-12-01 | v0.4.9 | Security batches 1 to 4 (#170 to #173): audited exports and API reads, evidence retention and independent evidence for Pass, risk re-review and offboarding hand-over, snapshots and Trust Center grants per choice and person, frozen populations lock, audit chain head check, elevation-only company writes, passkey step-up, vendor portal MFA, questionnaire answers reviewed, four-eyes company closure; malware scanning recorded as an accepted risk. Readiness check after deploys and HSTS preload (#169). |
| 2026-11-30 | v0.4.8 | Account erasure four-eyes checked in the database (#167, GAP-088); general API rate limit; HSTS, RPO and RTO documented. |
| 2026-11-30 | v0.4.7 | Eight segregation-of-duties findings fixed (#162); roles, module workflow pages and the gap report updated to match. |
| 2026-11-29 | v0.4.6 | README restructured as the production and user guide: architecture, production setup, roles and permissions, module workflows (36 generated pages), data protection notes, glossary. Access-control matrix, source map and gap report added (#160). |
| Earlier | v0.1 to v0.4.6 | See [`CHANGELOG.md`](CHANGELOG.md) for every release. |

---

## Appendix A. Development and testing

### Getting started

```bash
git clone https://github.com/ShahidCS/Selvara.git
cd Selvara/front-end
npm ci --ignore-scripts
npm run dev
```

Open <http://localhost:3000> and sign in with a demonstration account. Useful commands: `npm run typecheck`, `npm run lint`, `npm test` (unit), `npm run test:e2e` (end to end), `npm run ci` (type-check, unit tests, build). After changing access-control data, run `node .github/scripts/generate-rbac.mjs` from the repository root (`--check` verifies it).

### Demonstration accounts

Demonstration accounts exist only in the demonstration build (`NEXT_PUBLIC_API_MODE=mock`); a production build has none. They share the password `selvara-demo`, sessions end after one hour, and the second step shows its code on screen. All personas are synthetic.

| Persona | Role | Email |
|---|---|---|
| Dana Whitfield, Riley Quinn | Platform Super Admin | `dana.whitfield@demo.selvara.test`, `riley.quinn@demo.selvara.test` |
| Sam Hayes | Platform Support | `sam.hayes@demo.selvara.test` |
| Jordan Avery, Casey Morgan | Company Admin | `jordan.avery@demo.selvara.test`, `casey.morgan@demo.selvara.test` |
| Owen Hart, Taylor Reed | Process Owner | `owen.hart@demo.selvara.test`, `taylor.reed@demo.selvara.test` |
| Sam Lee | Risk Analyst | `sam.lee@demo.selvara.test` |
| Priya Nair | Member | `priya.nair@demo.selvara.test` |
| Morgan Blake | External Auditor | `morgan.blake@demo.selvara.test` |
| Grace Lin | Vendor Contact | `grace.lin@demo.selvara.test` |
| Lee Park | Trust Center Visitor | `lee.park@demo.selvara.test` |
| Robin Vale | Billing admin | `robin.vale@demo.selvara.test` |

On staging, use the *Staging demo* preview for these accounts; *Staging live* is a production build.

### Screens and routes

| Area | Routes |
|---|---|
| Overview | `/ws/overview`, `/ws/work`, `/ws/reports` |
| Assurance | `/ws/frameworks`, `/ws/controls`, `/ws/evidence`, `/ws/policies`, `/ws/audits`, `/ws/issues`, `/ws/incidents` |
| Internal risk | `/ws/people`, `/ws/access`, `/ws/risk`, `/ws/ai` |
| External risk and customer trust | `/ws/vendors`, `/ws/trust`, `/ws/questionnaires`, `/ws/commitments` |
| Settings | `/ws/integrations`, `/ws/api`, `/ws/assistant`, `/ws/team`, `/ws/billingws`, `/ws/auditlog`, `/ws/appsec` |
| Admin Console | `/admin/customers`, `/admin/billing`, `/admin/rates`, `/admin/mfa`, `/admin/adminlog`, `/admin/elevation`, `/admin/security` |
| Everyone | `/auth` (Your account), `/help` (Help centre) |
| Standalone | `/login`, `/vendor-portal`, `/trust/<company-code>` |

### Tests

- **Unit (Vitest):** security helpers, every server route group, the response guard, the credential policy, segregation-of-duties and approvals rules, scoring and output encoding.
- **Database (Vitest on Postgres in CI):** company isolation under row level security, the approvals and four-eyes guards, the audit chain and its head check, account erasure, company closure and the rate limit counter.
- **End to end (Playwright):** every route, the persona-by-route access matrix, privileged-access gating, injection resistance, accessibility (axe), layout. They run against the demonstration build.

Details: [`docs/guides/TESTING.md`](docs/guides/TESTING.md).

### Tech stack and repository layout

Next.js 16 (Pages Router), React 19, TypeScript, Tailwind CSS 4 (utilities only), Supabase (Postgres, Auth, Storage), Vitest and Playwright; six production packages. Exact versions: [`docs/architecture/STACK.md`](docs/architecture/STACK.md).

```
Selvara/
├── front-end/            the Next.js app: src/pages, src/features (one folder per module), src/components, src/server (API),
│                         src/lib and src/services (rules, deny by default), src/data (synthetic seed), tests/, e2e/
├── supabase/migrations/  schema, row level security and functions, one numbered file per migration
├── docs/                 architecture/, guides/ (including workflows/), security/, rbac-*.md and rbac/modules/ (see docs/ORGANIZATION.md)
└── .github/              workflows, the deploy action, pipeline scripts (including generate-rbac.mjs), rulesets
```

## Appendix B. Further documentation

| Document | Contents |
|---|---|
| [`docs/guides/SUPABASE.md`](docs/guides/SUPABASE.md) | Owner setup step by step: projects, variables, email, storage, first accounts, troubleshooting |
| [`docs/guides/workflows/`](docs/guides/workflows/README.md) | One workflow page per module (generated) |
| [`docs/rbac-matrix.md`](docs/rbac-matrix.md) · [CSV](docs/rbac-matrix.csv) | Who can do what: every module and action against the 10 roles |
| [`docs/rbac-source-map.md`](docs/rbac-source-map.md) | Where each access rule is enforced, file and line |
| [`docs/rbac-gap-report.md`](docs/rbac-gap-report.md) | Access-control findings, open and fixed |
| [`docs/security/SOD_MATRIX.md`](docs/security/SOD_MATRIX.md) | Segregation-of-duties, privileged-access and credential-policy contract |
| [`docs/security/CONTROLS.md`](docs/security/CONTROLS.md) | Security control register and the authentication API contract |
| [`docs/security/SECURITY.md`](docs/security/SECURITY.md) | Controls in place, known limitations, test log |
| [`docs/security/PIPELINE.md`](docs/security/PIPELINE.md) | CI/CD: gates, staging, release, supply chain, accepted risks |
| [`docs/security/DATA_RETENTION.md`](docs/security/DATA_RETENTION.md) | Retention schedule, erasure and the audit log |
| [`docs/security/EXCEPTIONS.md`](docs/security/EXCEPTIONS.md) | Accepted exceptions with owners and expiry |
| [`docs/security/OPEN-ACTIONS.md`](docs/security/OPEN-ACTIONS.md) | Open actions that follow from the deploy pipeline work and EX-04, with owners, due dates and status |
| [`docs/architecture/FRAMEWORKS.md`](docs/architecture/FRAMEWORKS.md) | Every framework covered, with sources and gaps |
| [`docs/architecture/PRODUCTION_PROGRAMME.md`](docs/architecture/PRODUCTION_PROGRAMME.md) | How every module moved to the server |
| [`docs/architecture/backend-v2/`](docs/architecture/backend-v2/README.md) | Back-end v2 design, audit and readiness gate |
| [`docs/architecture/DESIGN_SYSTEM.md`](docs/architecture/DESIGN_SYSTEM.md) | Design tokens, components and layout rules |
| [`docs/architecture/DECISIONS.md`](docs/architecture/DECISIONS.md) | Decisions taken and still open |
| [`docs/guides/TESTING.md`](docs/guides/TESTING.md) | Test strategy and gaps |
| [`CHANGELOG.md`](CHANGELOG.md) | Every release |

## Maintainers, security reporting and licence

- **Owner and maintainer:** [@ShahidCS](https://github.com/ShahidCS). Contributions are accepted from contributors the owner authorises; read [`docs/architecture/PORTING_GUIDE.md`](docs/architecture/PORTING_GUIDE.md) and the SoD matrix first, run `npm run ci` and `npm run test:e2e`, and never commit secrets or real personal data.
- **Security reporting:** do **not** open public issues for suspected vulnerabilities. Email **[security@selvara.com](mailto:security@selvara.com)**; the policy is in [`SECURITY.md`](SECURITY.md).
- **Licence:** Copyright (c) 2026 Selvara. **All rights reserved.** Proprietary software; no right to use, copy, modify, distribute or host it is granted except under a separate written agreement. See [`LICENSE`](LICENSE).
