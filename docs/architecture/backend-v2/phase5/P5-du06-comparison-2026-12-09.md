<!-- Status: DRAFT recommendation for the owner's DU-06 decision (OD-28). Vendor pages read 2026-12-09; nothing tested. -->
# DU-06 cross-check: transactional email and monitoring vendors (Frankfurt), read 2026-12-09

Scope: runbook `P5-open-items-runbook-2026-12-08.md` Part D; OD-28 (vendors hosted in Frankfurt, Germany, AWS eu-central-1); assumptions-log "DU-06 (SES)" second-pass row.
Status of every finding: **Confirmed (read on 2026-12-09)** from the vendor's own page unless marked otherwise. Nothing here was tested (no row is "Verified"). DRAFT working evidence, not legal advice.

## How the pages were read

- WebFetch could not resolve any host in this session (DNS failure). The pages were read with `curl` through the session proxy instead.
- **Blocked:** `www.mailgun.com` (pricing, sub-processors, legal), `sendgrid.com` (SendGrid pricing: `www.twilio.com/en-us/sendgrid/pricing` redirects there), and `a-us.storyblok.com` (the Grafana DPA PDF). Scores that depend on those pages are marked "not read" and score 0 or 1 under the runbook rule (0 = no or unknown).
- **Also reachable, though not on the stated list:** `www.datadoghq.com`, `trust.datadoghq.com` and `pricing.us-east-1.amazonaws.com` (the AWS price list JSON). They are the vendors' own hosts, so they are used here.

## Scoring rules

- Each criterion is scored 0 to 3. Weights come from Part D. Maximum = 3 x 20 = **60**.
- A score of 0 on C1 (stored **and** processed in Frankfurt or Germany, in writing) **rules the vendor out**. "EU" without a country, or an EU list that includes other countries with no way to pin Germany, scores 0 on C1.
- A score of 3 is given only where a page says it.

| # | Criterion | Weight |
|---|---|---|
| C1 | Stored and processed in Frankfurt or Germany, in writing | 3 |
| C2 | Sending or ingest does not leave the Region (or can be stopped) | 3 |
| C3 | DPA with SCCs and a published sub-processor list | 2 |
| C4 | SOC 2 Type II or ISO 27001 | 2 |
| C5 | SSO and MFA for the console; audit log of console actions | 2 |
| C6 | Retention can be set; deletion on request | 2 |
| C7 | PII scrubbing before storage (monitoring) / content handling (email) | 2 |
| C8 | Price at V2-R0 volume (10,000 emails a month; 5 GB a month of logs and errors) | 2 |
| C9 | Works from Vercel functions and AWS (API/SMTP; OTLP) | 1 |
| C10 | Exit: export of data and configuration | 1 |

---

## 1. Transactional email: scores

| Vendor | C1 (x3) | C2 (x3) | C3 (x2) | C4 (x2) | C5 (x2) | C6 (x2) | C7 (x2) | C8 (x2) | C9 (x1) | C10 (x1) | Weighted total /60 | Status |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Amazon SES (eu-central-1)** | 3 | 3 | 3 | 3 | 3 | 2 | 2 | 3 | 3 | 2 | **55** | Recommended |
| SendGrid (EU data residency) | **0** | 1 | 3 | 1 | 0 | 1 | 1 | 0 | 3 | 1 | 25 | **Ruled out** (EU-wide: Frankfurt, Dublin and Amsterdam, with no Germany pin; point deletes go through the USA) |
| Mailgun (EU region) | **0** | 2 | 0 | 0 | 0 | 0 | 1 | 0 | 3 | 1 | 15 | **Ruled out for now** (allowed pages say only "EU"; the country is not stated; www.mailgun.com blocked) |
| Brevo | **0** | 0 | 3 | 3 | 1 | 1 | 1 | 1 | 3 | 2 | 33 | **Ruled out** (servers in France (OVH) and Belgium (GCP)) |
| Postmark | **0** | 0 | 2 | 1 | 0 | 3 | 1 | 3 | 3 | 1 | 25 | **Ruled out** (hosted near Chicago and on AWS; "no plans to add servers in the EU") |

Arithmetic for SES: 3x3 + 3x3 + 3x2 + 3x2 + 3x2 + 2x2 + 2x2 + 3x2 + 3x1 + 2x1 = 9+9+6+6+6+4+4+6+3+2 = 55.

**Email price at 10,000 emails a month**

| Vendor | Plan | Arithmetic | Monthly price | Page |
|---|---|---|---|---|
| SES | À la carte | 10,000 / 1,000 x USD 0.10 = USD 1.00, plus USD 0.12 per GB of attachments (negligible) | **USD 1.00** | https://aws.amazon.com/ses/pricing/ |
| SES | Essentials (the default for new account/Region pairs from 21 July 2026) | 10 x USD 0.16 = USD 1.60 | USD 1.60 (switch to à la carte at any time) | same |
| Postmark | Basic | USD 15.00 includes 10,000 emails | USD 15.00 (ruled out) | https://postmarkapp.com/pricing |
| Brevo | Starter | USD 9/mo "from 5,000 emails"; the 10,000 tier was not shown in the page text | not confirmed (ruled out) | https://www.brevo.com/pricing/ |
| SendGrid | Pro (EU residency needs Pro or Premier plus a dedicated EU IP) | sendgrid.com pricing blocked | not read (ruled out) | https://www.twilio.com/docs/sendgrid/data-residency/faq |
| Mailgun | n/a | www.mailgun.com blocked | not read | n/a |

---

## 2. Monitoring and error tracking: scores

| Vendor | C1 (x3) | C2 (x3) | C3 (x2) | C4 (x2) | C5 (x2) | C6 (x2) | C7 (x2) | C8 (x2) | C9 (x1) | C10 (x1) | Weighted total /60 | Status |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **AWS CloudWatch (eu-central-1)** | 3 | 3 | 3 | 3 | 3 | 3 | 2 | 3 | 2 | 2 | **56** | Recommended (logs, metrics, traces) |
| Datadog EU1 | 2 | 2 | 3 | 3 | 3 | 3 | 2 | 2 | 3 | 2 | **49** | Passes C1 (Germany, city not stated) |
| **Sentry (EU, Frankfurt)** | 2 | 2 | 3 | 3 | 3 | 2 | 3 | 2 | 3 | 1 | **48** | Runner-up; best error tracking |
| Grafana Cloud (EU Germany, AWS eu-central-1) | 2 | 2 | 2 | 3 | 2 | 2 | 1 | 3 | 3 | 2 | **43** | Passes C1 |
| Better Stack | **0** | 0 | 3 | 2 | 2 | 1 | 1 | 2 | 3 | 1 | 25 | **Ruled out** (only "EU regions"; DPA allows US processing; a custom location is Enterprise only) |

Arithmetic:
- CloudWatch: 9+9+6+6+6+6+4+6+2+2 = 56.
- Datadog: 6+6+6+6+6+6+4+4+3+2 = 49.
- Sentry: 6+6+6+6+6+4+6+4+3+1 = 48.
- Grafana: 6+6+4+6+4+4+2+6+3+2 = 43.

The criteria do not weight **error-tracking features** (grouping into issues, release and source-map linking, new-issue alerts). CloudWatch has none of these natively. Sentry and Datadog have them. See the recommendation below.

**Monitoring price at about 5 GB a month of logs and errors**

| Vendor | Plan | Arithmetic | Monthly price | Page |
|---|---|---|---|---|
| CloudWatch (Frankfurt) | Pay as you go | Ingest 5 GB x USD 0.63 = 3.15; data protection (masking) 5 GB x USD 0.12 = 0.60; storage at 30-day retention, about 5 GB x USD 0.0324 = 0.16 | **about USD 3.91** before free tier (the free tier covers the first 5 GB of ingestion: about USD 0.76 within it) | https://aws.amazon.com/cloudwatch/pricing/ ; Frankfurt rates from https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonCloudWatch/current/eu-central-1/index.json |
| Sentry | Team (no SAML) | USD 29/mo monthly (USD 26 annual); includes 5 GB logs and 50,000 errors; over that, USD 0.50/GB and from USD 0.000363 per error | USD 29 | https://sentry.io/pricing/ |
| Sentry | **Business (needed for SAML + SCIM)** | USD 89/mo; same included volume | **USD 89** | same |
| Datadog EU1 | Error Tracking + Log Management (annual rates) | Error Tracking flat USD 25 (under 50,000 errors); log ingest 5 GB x USD 0.10 = 0.50; Standard indexing (15 days), assuming about 1 KB per event so about 5 M events x USD 1.70 = 8.50. Sensitive Data Scanner and Audit Trail are extra (prices not read) | **about USD 34** plus add-ons (on-demand: 36 + 0.50 + 12.75 = about USD 49) | https://www.datadoghq.com/pricing/?product=log-management ; ?product=error-tracking |
| Grafana Cloud | Pro | USD 19 platform fee includes 50 GB logs ingested a month and 30-day retention; 5 GB is inside it | **USD 19** | https://grafana.com/pricing/ |
| Better Stack | Pay as you go (ruled out) | 3 GB a month free (3-day retention), then per-GB ingest and retention; Responder licence USD 29 to 34 | not computed (ruled out) | https://betterstack.com/pricing |

---

## 3. Evidence (all read 2026-12-09)

### Email

| Vendor | Criterion | Finding | URL |
|---|---|---|---|
| SES | C1 | AWS sub-processor list: infrastructure entity "A100 ROW GmbH", processing location "Germany", "AWS Region: Europe (Frankfurt)". For SES, "The processing location is the customer's selected AWS Region(s), and the location of the customer's end users". The seller entity for SES is AMCS LLC (USA). | https://aws.amazon.com/compliance/sub-processors/ |
| SES | C1 | "We will not move or replicate your content outside of your chosen AWS Region(s), except as necessary to provide the services you initiated, or as necessary to comply with the law..." | https://aws.amazon.com/compliance/data-privacy-faq/ |
| SES | C1 (metadata) | "Account information" (names, usernames, phone numbers, email addresses, billing) falls under the AWS Privacy Notice, not under the Region commitment. Resource identifiers, tags and policies are not customer content. | https://aws.amazon.com/compliance/data-privacy-faq/ |
| SES | C1, C9 | eu-central-1 endpoints: `email.eu-central-1.amazonaws.com` and SMTP `email-smtp.eu-central-1.amazonaws.com` | https://docs.aws.amazon.com/general/latest/gr/ses.html |
| SES | C2 | Global shared delivery: SES "might instead choose" a shared IP "in another AWS Region"; "Your email is still accepted, processed, and logged in the AWS Region that you send from." It is enabled by default for accounts that start using SES in a Region on or after 19 November 2026. To disable: `PutAccountDeliveryAttributes` (account); `SharedPoolDeliveryMode=REGIONAL` in `DeliveryOptions` (`CreateConfigurationSet` / `PutConfigurationSetDeliveryOptions`); view with `GetAccount`. This matches the assumptions-log row. | https://docs.aws.amazon.com/ses/latest/dg/shared-ip.html#global-shared-delivery |
| SES | C3 | The AWS Service Terms include the June 2021 SCCs, and the AWS DPA applies them automatically; there is a sub-processor page | https://aws.amazon.com/compliance/gdpr-center/ ; https://aws.amazon.com/compliance/sub-processors/ |
| SES | C4 | SES is in scope for SOC 1, 2 and 3 (list updated 24 Nov 2026); reports are in AWS Artifact | https://aws.amazon.com/compliance/services-in-scope/SOC/ ; https://docs.aws.amazon.com/ses/latest/dg/compliance-validation.html |
| SES | C5 | AWS recommends IAM Identity Center, MFA and CloudTrail; SES API calls are logged in CloudTrail | https://docs.aws.amazon.com/ses/latest/dg/data-protection.html ; https://docs.aws.amazon.com/ses/latest/dg/logging-using-cloudtrail.html |
| SES | C6, C7 | No page read states how long SES holds message content. Event data goes to destinations we own (CloudWatch, SNS, Firehose), with our retention. SES scans content and attachments for spam and malware. | https://aws.amazon.com/ses/faqs/ |
| SES | C8 | À la carte USD 0.10 per 1,000 emails; Essentials USD 0.16, Pro USD 0.22 (+USD 105/mo); free tier of 3,000 message charges a month for 12 months | https://aws.amazon.com/ses/pricing/ ; https://aws.amazon.com/ses/faqs/ |
| SendGrid | C1 | EU data residency locations: EU-Central-1 = Frankfurt, Germany; EU-West-1 and DUB1 = Dublin, Ireland; AMS1 = Amsterdam, Netherlands. Retrieval, consultation, use and restriction have "Global access". Engineering "may retrieve" EU PII. "Point Delete Services, data leaves the region for up to 24 hours" (Destruction: USA). Anonymised data goes to global locations. | https://www.twilio.com/docs/sendgrid/data-residency/locations-eu |
| SendGrid | C2 | Requires an EU subuser, the `https://api.eu.sendgrid.com` endpoint and a dedicated EU IP. A parent or global subuser "routes data outside the EU". Pro or Premier only. The Activity, Validation and Geostats features are not available. | https://www.twilio.com/docs/sendgrid/data-residency/faq |
| SendGrid | C3 | Twilio DPA (EU SCC annexes); sub-processors include AWS "Email (SendGrid)" in USA and EU, and DataBank and Lumen (North America) | https://www.twilio.com/en-us/legal/data-protection-addendum ; https://www.twilio.com/en-us/legal/sub-processors |
| Mailgun | C1, C2 | "Mailgun allows the ability to send and receive email in US, EU and AU regions... message data never leaves the region in which it is processed." The country of "EU" is not stated. **Global** (outside the region): Account Metadata, Users, Billing Details, API Keys. **Region-bound:** domains, MIME content, event logs, metrics, suppressions, lists, tags, routes, IPs. Endpoints: `api.eu.mailgun.net`, `smtp.eu.mailgun.org`. | https://documentation.mailgun.com/docs/mailgun/api-reference/api-overview |
| Brevo | C1 | DPA Annex 2: OVH hosting (server location France); GCP hosting (server location Belgium); Cloudflare US/EU; Zendesk EU/USA. "The Services may at times require the Processing of Customer Data outside the EEA" (SCCs, DPF). | https://www.brevo.com/legal/termsofuse/ (Appendix 3) |
| Brevo | C4 | "ISO 27001:2022-certified"; "Our servers are located in the EU" | https://www.brevo.com/features/data-security/ |
| Postmark | C1 | "Postmark's primary data and servers are hosted at Deft's data center (located outside of Chicago), and Amazon Web Services... We currently don't have plans to add servers in the EU". Postmark "has not undergone a SOC audit". Content and metadata are kept 45 days by default. | https://postmarkapp.com/eu-privacy |
| Postmark | C6, C8 | Basic USD 15/mo (10,000 emails, 45-day retention); Pro USD 16.50 (retention customisable up to 365 days) | https://postmarkapp.com/pricing |

### Monitoring

| Vendor | Criterion | Finding | URL |
|---|---|---|---|
| CloudWatch | C1, C3 | Same AWS evidence as SES (Frankfurt infrastructure entity, Region commitment, DPA and SCCs). CloudWatch is listed under "service improvement" processing in several countries only "to the extent that an Amazon CloudWatch feature is enabled and such feature is identified to you as powered by artificial intelligence or machine learning", unless the customer opts out. | https://aws.amazon.com/compliance/sub-processors/ |
| CloudWatch | C2, C9 | OTLP endpoints are per Region: `https://logs.<Region>.amazonaws.com/v1/logs` (also metrics, traces and RUM endpoints). They need SigV4 (from Vercel: OIDC role). | https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-OTLPEndpoint.html |
| CloudWatch | C4 | CloudWatch and CloudWatch Logs are in SOC scope | https://aws.amazon.com/compliance/services-in-scope/SOC/ |
| CloudWatch | C6 | Retention is set per log group, with account-level retention policies; log groups can be deleted | https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html |
| CloudWatch | C7 | Data protection policies "audit and mask sensitive data... masked at all egress points"; users with `logs:Unmask` see the data. So the data is **stored unmasked**: not scrubbed before storage (score 2). | https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/mask-sensitive-log-data.html |
| CloudWatch | C8 | Frankfurt: USD 0.63/GB Standard ingest; USD 0.0324/GB-month storage; USD 0.12/GB data protection; USD 0.0063/GB Logs Insights scanned | https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonCloudWatch/current/eu-central-1/index.json ; https://aws.amazon.com/cloudwatch/pricing/ |
| Sentry | C1 | EU = "Frankfurt, Germany". Stored there: errors, transactions, spans, logs, metrics, replays, releases, source maps and backups. But: "Your selection determines your data storage location only. Sentry will continue to access and process your data in accordance with your agreement". | https://docs.sentry.io/organization/data-storage-location/ |
| Sentry | C1 (metadata) | "May be stored in the US, regardless": user accounts and 2FA authenticators, organisation settings and teams, **organisation audit logs**, project metadata, DSN keys, access tokens, detailed usage data, SSO, SAML and SCIM metadata, integration metadata, cron check-ins; support data "will be stored in the US". Uptime checks are stored in all locations. | same |
| Sentry | C2 | Use `de.sentry.io` "to ensure that your API requests are only processed within your selected data storage location". The location cannot be changed after the org is created. Sub-processors include Anthropic and OpenAI (US, "AI/ML services": Seer), which should be turned off. | same ; https://sentry.io/legal/subprocessors/ |
| Sentry | C3 | DPA with SCCs (clause 9 references); sub-processor list | https://sentry.io/legal/dpa/ ; https://sentry.io/legal/subprocessors/ |
| Sentry | C4 | "SOC 2 Type 2 & ISO 27001" | https://sentry.io/trust/ ; https://sentry.io/pricing/ |
| Sentry | C5 | MFA (TOTP, U2F); SAML + SCIM on Business and Enterprise only; organisation audit logs exist (stored in US) | https://sentry.io/security/ ; https://sentry.io/pricing/ |
| Sentry | C6 | Retention is fixed by plan (30 or 90 days; custom only via Enterprise); bulk delete of issue events; account deletion makes data inaccessible within 24 h, then deleted | https://docs.sentry.io/security-legal-pii/security/data-retention-periods/ ; https://sentry.io/security/ |
| Sentry | C7 | Server-side scrubbing is on by default. Advanced Data Scrubbing redacts "just before it is saved in Sentry". There is an option to not store IP addresses. | https://docs.sentry.io/security-legal-pii/scrubbing/server-side-scrubbing/ ; https://docs.sentry.io/security-legal-pii/scrubbing/advanced-datascrubbing/ |
| Sentry | C9 | OTLP ingest of traces and logs (not metrics); Vercel integration | https://docs.sentry.io/concepts/otlp/ ; https://docs.sentry.io/integrations/deployment/vercel/ |
| Sentry | C10 | Data cannot be moved between SaaS orgs; relocation covers configuration only (self-hosted) | https://docs.sentry.io/organization/data-storage-location/ |
| Datadog | C1 | EU1 = `app.datadoghq.eu`, location "EU (Germany)" (city not stated). "Each site is completely independent, and you cannot share data across sites." | https://docs.datadoghq.com/getting_started/site/ |
| Datadog | C1, C3 | Sub-processors: Google LLC (US, Germany) infrastructure; AWS and Azure; AI services in the US (Anthropic, OpenAI and others); support in the US (Salesforce, Zendesk); affiliates in many countries. The DPA has SCCs. | https://www.datadoghq.com/legal/subprocessors/ ; https://www.datadoghq.com/legal/data-processing-addendum/ |
| Datadog | C4 | SOC 2 Type 2 and ISO/IEC 27001 listed | https://trust.datadoghq.com/ |
| Datadog | C5 | SAML; MFA; Audit Trail with 3/7/15/30/90-day retention | https://docs.datadoghq.com/account_management/saml/ ; https://docs.datadoghq.com/account_management/audit_trail/ |
| Datadog | C6 | Per-index retention; "Delete Data" for logs; non-log data deleted through Support | https://docs.datadoghq.com/logs/log_configuration/indexes/ ; https://docs.datadoghq.com/account_management/delete_data/ |
| Datadog | C7 | Sensitive Data Scanner redacts or hashes in the stream; the Agent can mask with `mask_sequences`. No page read says the cloud scanner acts before storage (score 2). | https://docs.datadoghq.com/security/sensitive_data_scanner/ ; https://docs.datadoghq.com/data_security/logs/ |
| Datadog | C9 | A direct OTLP intake endpoint exists "when deploying a Collector or Agent is not feasible", for example serverless | https://docs.datadoghq.com/opentelemetry/setup/otlp_ingest/ |
| Datadog | C10 | Log archives to S3, GCS or Azure | https://docs.datadoghq.com/logs/log_configuration/archives/ |
| Grafana | C1 | "EU Germany / AWS eu-central-1 / Direct from Grafana & AWS Marketplace". A stack's region cannot be changed. Germany stacks: `prod-eu-west-2`, `prod-eu-west-4`. | https://grafana.com/docs/grafana-cloud/platform/security-and-account-management/account-management/regional-availability/ ; .../region-url-formats/ |
| Grafana | C1, C2 | Sub-processors: AWS, GCP and Azure "USA (Default)*" with EU selectable; **Twilio SendGrid USA for "Email, Alerting for SaaS"**; Anthropic and OpenAI US (optional AI). No page read states where the grafana.com account and portal data live. | https://grafana.com/legal/list-of-subprocessors/ |
| Grafana | C3 | A DPA exists (pre-signed PDF), but the PDF host `a-us.storyblok.com` is blocked, so the SCC text was not read (score 2) | https://grafana.com/legal/data-processing-agreement/ |
| Grafana | C4 | "ISO 27001" (A-LIGN) and "SOC 2 Type 2" | https://grafana.com/security/ |
| Grafana | C5 | MFA (TOTP); SAML, OIDC and SCIM at stack level; the docs list "SAML SSO (Private Preview)" for the Cloud portal; an audit log exists. The plan tier was not confirmed (score 2). | https://grafana.com/docs/grafana-cloud/platform/security-and-account-management/security-and-access/authentication-and-permissions/ |
| Grafana | C6, C8 | Pro USD 19/mo plus usage; 50 GB logs a month included; 30-day logs retention; custom retention on Enterprise only (USD 25,000/yr minimum) | https://grafana.com/pricing/ |
| Grafana | C7 | Only client-side redaction (Alloy `otelcol.processor.redaction`); no server-side scrubbing found | https://grafana.com/llms-full.txt (docs index) |
| Grafana | C9 | OTLP gateway per region | https://grafana.com/docs/grafana-cloud/send-data/otlp/send-data-otlp/ |
| Better Stack | C1 | "By default, all data is stored in the EU regions in... DIN ISO/IEC 27001-certified data centers"; custom locations for Enterprise only. The DPA says Better Stack "may transfer and process personal data to and in the United States". Sub-processors: Hetzner (Europe), Google Ireland, AWS (US), Cloudflare (Global). AWS Direct Connect ingestion is in eu-central-1 (ingest only). | https://betterstack.com/security ; https://betterstack.com/dpa ; https://betterstack.com/dpa/schedules ; https://betterstack.com/pricing |
| Better Stack | C4, C5 | SOC 2 Type 2 (under NDA); SSO/SAML | https://betterstack.com/security |

---

## 4. Recommendations

### Transactional email: **Amazon SES in eu-central-1** (55/60)
- SES is the only candidate with a written Frankfurt commitment for both storage and processing. That is the AWS Region commitment plus the sub-processor entry "Germany / Europe (Frankfurt)".
- It is also the cheapest (about USD 1 to 1.60 a month) and runs in the AWS account Selvara already uses.
- **Must configure:**
  - `REGIONAL` Global shared delivery at account level (`PutAccountDeliveryAttributes`) and on every configuration set (`SharedPoolDeliveryMode=REGIONAL`), checked with `GetAccount` in the release checks.
  - Only the eu-central-1 API and SMTP endpoints.
  - Event destinations only in eu-central-1.
  - Optionally, the à la carte plan instead of the default Essentials plan.
- **Account metadata:** AWS account information (names, emails, billing) and resource identifiers or tags sit outside the Region commitment under the AWS Privacy Notice. This is the same exposure Selvara already accepts for KMS, S3 and RDS, so SES adds nothing new.
- There is no runner-up that meets OD-28.
  - SendGrid EU is the nearest, but it is EU-wide (Frankfurt, Dublin and Amsterdam) with no Germany pin.
  - Mailgun EU needs a check of www.mailgun.com: if Mailgun states "Germany" in writing, it becomes the runner-up. It already publishes that account metadata, users, billing and API keys are global.

### Monitoring and error tracking: **AWS CloudWatch in eu-central-1** for logs, metrics and traces (56/60); **runner-up Sentry EU (Frankfurt)** (48/60) for error tracking
- CloudWatch is the only monitoring candidate with written storage **and** processing in Frankfurt. It costs about USD 4 a month at 5 GB.
- It lacks error grouping, so error tracking would be built from Logs Insights queries and alarms.
- **Must configure:**
  - eu-central-1 OTLP and Logs endpoints only.
  - Log-group retention set explicitly, plus an account-level retention policy.
  - A data protection policy on every log group. It masks at read, not at write, so the application must still not log personal data.
  - An AWS Organizations AI-services opt-out policy, so that CloudWatch AI features do not process data in other countries.
- **Account metadata:** same as SES (the AWS account is already in use).
- Sentry EU (data org on `de.sentry.io`, set when the org is created and unchangeable) is the best tool if the owner wants real error tracking.
  - Business plan for SAML, USD 89 a month. Turn off the Seer AI features. Use only the `ingest.de.sentry.io` DSN and `de.sentry.io` API.
  - But its own page says org settings, **audit logs**, SSO, SAML and SCIM metadata, DSN keys, user accounts and support data are stored in the US, and processing is not committed to Frankfurt.
  - If OD-28 is ruled to cover vendor account metadata, Sentry (and probably Datadog and Grafana, which state nothing about it) fails. CloudWatch then stands alone.
  - If it does not cover metadata, Sentry EU as an add-on for errors is a reasonable second layer.
- **Datadog EU1 (49)** passes on "Germany" but names no city, gives no processing commitment and lists many US AI and support sub-processors.
- **Grafana Cloud (43)** offers AWS eu-central-1, but it sends alert emails through SendGrid USA and has no server-side scrubbing.
- **Better Stack** is ruled out.
