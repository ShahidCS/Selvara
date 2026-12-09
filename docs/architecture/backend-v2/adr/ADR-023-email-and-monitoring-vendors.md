# ADR-023: Transactional email and monitoring vendors in Frankfurt (DU-06)

| | |
|---|---|
| Status | **Proposed: draft recommendation, owner decision pending (OD-28)**. Written rev P5c (2026-12-09). OD-28 decided the region (Frankfurt, Germany; AWS eu-central-1); the vendor choice is open. |
| Date | 2026-12-09 |
| Workstream | 2H (H-AC-07 email, H-AC-08 observability, H-7 monitoring, H-9 email), 2F (F-C-18 SIEM, F-ISO-43 detector, F-DR-08), 2G (G-SP-06 subprocessors) |
| Related | DU-06, OD-28, OD-25 (DU-04: AWS), ADR-022, ADR-003 (VC-24 detector join), ADR-005; DU-24; RA3-07, RA3-12; runbook Part D |
| Detail | [phase5/P5-du06-comparison-2026-12-09.md](../phase5/P5-du06-comparison-2026-12-09.md) (scores, prices, evidence with URLs); assumptions-log "Third pass recorded 2026-12-09" |
| Note | Vendor pages read on 2026-12-09; nothing tested. DRAFT for qualified legal and compliance review; not legal advice. |

## Context

- DU-06 is mandatory for the MVP and needed before V2-R0: S1 paging needs a monitoring vendor, and the tenant-mismatch detector (2F F-ISO-43) joins KMS logs with the router span log in it. Email carries sign-in and notification mail (H-AC-07, H-9).
- OD-28 (2026-12-08): both vendors are hosted in Frankfurt, Germany (`R1`, AWS eu-central-1).
- The comparison scored each candidate on ten weighted criteria (maximum 60). A score of 0 on C1 (stored **and** processed in Frankfurt or Germany, in writing) rules a vendor out. Error-tracking features (issue grouping, release and source-map linking) are not among the criteria.
- Expected V2-R0 volume: about 10,000 emails and about 5 GB of logs and errors a month.

## Options considered

### Transactional email

| Option | Score /60 | Result | Main reason |
|---|---|---|---|
| **Amazon SES (eu-central-1)** | 55 | Recommended | Only candidate with a written Frankfurt commitment for storage and processing (AWS Region commitment; sub-processor entry "Germany / Europe (Frankfurt)"); about USD 1 to 1.60 a month; same AWS organisation (ADR-022) |
| SendGrid (EU data residency) | 25 | Ruled out | EU-wide (Frankfurt, Dublin, Amsterdam) with no Germany pin; point deletes go through the USA |
| Mailgun (EU region) | 15 | Ruled out for now | Reachable pages say only "EU"; vendor site was blocked. Becomes the runner-up only if it states Germany in writing |
| Brevo | 33 | Ruled out | Servers in France and Belgium |
| Postmark | 25 | Ruled out | Hosted in the US; no EU servers planned |

No email runner-up meets OD-28.

### Monitoring and error tracking

| Option | Score /60 | Result | Main reason |
|---|---|---|---|
| **AWS CloudWatch (eu-central-1)** | 56 | Recommended (logs, metrics, traces, alarms) | Only candidate with written storage **and** processing in Frankfurt; about USD 4 a month at 5 GB; no native error grouping |
| **Sentry EU (Frankfurt)** | 48 | Optional runner-up for error tracking | Best error tracking; event data stored in Frankfurt; but account metadata stored in the US (see below); Business plan USD 89 a month for SAML |
| Datadog EU1 | 49 | Passes C1, not recommended | "Germany" with no city; no processing commitment; many US AI and support sub-processors |
| Grafana Cloud (EU Germany) | 43 | Passes C1, not recommended | Alert emails sent through a US email provider; no server-side scrubbing |
| Better Stack | 25 | Ruled out | Only "EU regions"; DPA allows US processing |

## Decision (recommended; owner decision pending)

1. **Email: Amazon SES in eu-central-1.**
2. **Monitoring: AWS CloudWatch in eu-central-1** for logs, metrics, traces and alarms, including S1 paging and the F-ISO-43 detector join. Error tracking is built from Logs Insights queries and alarms.
3. **Optional: Sentry EU** as a second layer for error tracking only, if the owner wants issue grouping and release linking, **and only if** OD-28 is ruled not to cover vendor account metadata (open question below).
4. **Mandatory residency settings.** Each is set in infrastructure code and checked in the release checks (2H). A failed check blocks the release.

   **SES**
   - Global Shared Delivery off: `REGIONAL` at account level (`PutAccountDeliveryAttributes`) and `SharedPoolDeliveryMode=REGIONAL` on every configuration set. It is on by default for accounts that start using SES in a Region on or after 19 November 2026, and may then send from shared IPs in other Regions (mail is still accepted, processed and logged in eu-central-1). The release check reads it with `GetAccount` and with each configuration set's delivery options.
   - Only the eu-central-1 endpoints: `email.eu-central-1.amazonaws.com` and `email-smtp.eu-central-1.amazonaws.com`.
   - Event destinations only in eu-central-1 (CloudWatch, SNS, Firehose), with the retention of decision 4 (CloudWatch).
   - The à la carte plan may replace the default Essentials plan (cost only).

   **CloudWatch**
   - Only the eu-central-1 Logs and OTLP endpoints; from Vercel through the OIDC role (ADR-022 decision 5).
   - Retention set explicitly on every log group, plus an account-level retention policy; no log group with "never expire".
   - A data protection (masking) policy on every log group. It masks on read, not on write, so the data is stored unmasked: the application still logs ids, never bodies, field values or personal data (2F F-ISO-34, F-SD-07). `logs:Unmask` is held only by R-B (or R-DEP standing in).
   - The AWS Organizations AI-services opt-out policy (ADR-022 decision 6), so that CloudWatch AI features do not process data in other countries.

   **Sentry (only if decision 3 is taken)**
   - Organisation created with data storage location EU (Frankfurt); it cannot be changed later.
   - Only the `ingest.de.sentry.io` DSN and the `de.sentry.io` API.
   - Seer and every other AI feature turned off.
   - Server-side and advanced data scrubbing on; IP addresses not stored.
   - Business plan for SAML and SCIM.

## Open question for the owner

**Does OD-28 cover vendor account metadata?** Every candidate keeps some account metadata outside the chosen region.
- AWS: account information (names, emails, billing) and resource identifiers, tags and policies fall under the AWS Privacy Notice, not the Region commitment. Selvara already accepts this for KMS, S3 and RDS (ADR-022), so SES and CloudWatch add nothing new.
- Sentry: user accounts and 2FA authenticators, organisation settings, **organisation audit logs**, project metadata, DSN keys, access tokens, SSO, SAML and SCIM metadata, and support data may be stored in the US; processing is not committed to Frankfurt.
- If OD-28 covers account metadata, Sentry fails (and probably Datadog and Grafana, which state nothing about it), and CloudWatch stands alone. If it does not, Sentry EU is a reasonable optional second layer for errors.

## Consequences

- Both recommended services run in the AWS organisation of ADR-022: no new subprocessor beyond AWS, one DPA, one administration model. Sentry, if taken, is a new subprocessor for 2G G-SP-06 and DU-24.
- Cost at V2-R0 volume (read 2026-12-09): SES about USD 1 to 1.60 a month; CloudWatch about USD 3.91 a month before the free tier (ingest USD 0.63 per GB, masking USD 0.12 per GB, storage USD 0.0324 per GB-month); Sentry Business USD 89 a month if taken.
- CloudWatch has no native error grouping: the team writes and maintains the Logs Insights queries and alarms for new-error detection.
- SES message content retention is not stated on the pages read; event data goes only to destinations Selvara owns.
- DU-24 (DPA outline and subprocessor list) can proceed once this ADR is accepted.

## Security and privacy implications

- Logs hold user ids, IP addresses and request metadata of every tenant (2F F-T-120). Console access is limited to R-A and R-B (or R-DEP standing in) with hardware-key MFA; CloudTrail records console and API actions.
- Masking on read is not scrubbing before storage; the control remains "no personal data or field values in logs", tested by ADR-003 V3-08.
- Email content passes through SES, which scans content and attachments for spam and malware. Emails carry no tenant business content beyond what the notification needs (2H H-9).
- *(DRAFT for qualified review)* The transfer position for AWS (US-headquartered, processing in eu-central-1) and, if chosen, Sentry (account metadata in the US) is part of the counsel review (DU-24, DU-27).

## Verification

| ID | Check |
|---|---|
| V-023-1 | Release check: `GetAccount` shows SES shared-pool delivery `REGIONAL` at account level, and every configuration set has `SharedPoolDeliveryMode=REGIONAL`; any other value fails the release. |
| V-023-2 | Static and configuration check: email and monitoring clients use only eu-central-1 endpoints (and, if Sentry is taken, only `de.sentry.io` hosts); SES event destinations are in eu-central-1. |
| V-023-3 | Release check: every CloudWatch log group has an explicit retention and a data protection policy; an account-level retention policy exists; `logs:Unmask` is held only by the named roles. |
| V-023-4 | The AWS Organizations AI-services opt-out policy is attached (shared with V-022-4). |
| V-023-5 | S1 paging test: a synthetic S1 alarm in CloudWatch pages the on-call people within the target time; the F-ISO-43 detector join runs on CloudWatch data (with the VC-24 result). |
| V-023-6 | If Sentry is taken: organisation location EU, Seer off, data scrubbing on, IP storage off, SAML enforced; checked at creation and in the release checks. |

## Revision notes

| Rev | Date | Change | Source |
|---|---|---|---|
| P5c | 2026-12-09 | Written as the DU-06 ADR template with the residency settings (RA3-07, RA3-12), from the DU-06 comparison. Status Proposed until the owner chooses the vendors and answers the account-metadata question. The decisions-log ADR index needs a row for this ADR (outside this documentation pass's file scope). | DU-06, OD-28; RA3-07, RA3-12; P5-du06-comparison-2026-12-09; assumptions-log second and third passes |
