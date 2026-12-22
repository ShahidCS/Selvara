# Assumptions log (unified, Phase 3)

| | |
|---|---|
| Status | Unified register, Phase 3 (2026-11-23). Replaces the Phase 1 log and the per-workstream "New assumptions" blocks of 2A to 2K (P3-X3-19). (rev P3) |
| Sources | Phase 1 (P1), Phase 2 workstreams 2A to 2K, Phase 3 review X3 register B, owner decisions (Phase 2 summary §8), design-authority rulings DA-01 to DA-15 |
| Revision | Phase 5 documentation pass (2026-11-24, rev P5): A-24 closed against OQ-22; vendor-fact references extended to VC-23 to VC-34 (section "Vendor facts to verify (OD-14)" below); statuses of A-23, A-28, A-39, A-43 and A-48 updated. **Last updated 2026-12-09 (rev P5c):** high-impact statuses restated after the three vendor passes (RA3-08); A-17, A-45 and A-47 confirmed by vendor documentation (not tested); the high-impact list rewritten; the F7 row and the VC-23 to VC-34 result column corrected. Owner acceptance drafts: [phase5/P5-owner-acceptance-drafts-2026-12-09.md](phase5/P5-owner-acceptance-drafts-2026-12-09.md). |
| Status values | **Validated** (confirmed by the owner or a source; "Confirmed by vendor documentation, not tested" (rev P5c) means a documentary fact read on the vendor's own page or documentation sources; it is not a test and is not "Validated" for the gate unless the owner accepts it), **Closed** (resolved by design or decision, so no longer an assumption), **Open**. "HI" marks high impact. Items whose status changed in Phase 3 end with (rev P3). |
| Compliance note | Legal assumptions (A-05, A-10, A-14, A-33, A-52 to A-54) are **DRAFT** pending qualified legal review. |

| ID | Assumption (short) | Source | Validate by | Status | HI |
|---|---|---|---|---|---|
| A-01 | Greenfield data plane | P1 | Owner Q-01 | Validated | |
| A-02 | Inventory comes from this repo's front end | P1 | Owner Q-30 | Validated | |
| A-03 | Front-end routes and shapes may change | P1 | Owner Q-29 | Validated | |
| A-04 | Stripe, email and AI providers remain subprocessors | P1 | Owner; VC-07 | Open: Stripe not usable by `ENT-PK` (OD-01); MoR to be added if chosen | |
| A-05 | Global control plane may hold identity data outside a tenant's region | P1 | Legal (OD-08) | Accepted as DRAFT by the owner (OD-29); counsel review before the first sale | HI |
| A-06 | All compliance output is a draft | P1 | Policy | Validated | |
| A-07 | One project holds launch tenants; second cell past a measured threshold | P1 | J-PERF | Open (merged with A-11, A-15, A-60 under CR-1) | HI |
| A-08 | Two people hold R-A and R-B | P1 | OQ-12 | **Superseded by A-08b** (rev P5): the Phase 5 sign-off shows one person in both roles; owner instruction of 2026-11-24 (ADR-021) | |
| A-08b | Two different people take part in every platform four-eyes action. R-A and R-B may be held by one person in combined-role mode, with R-DEP as the mandatory second person (ADR-021) | P5 | Owner acceptance of ADR-021; R-DEP appointed and recorded in SOD_MATRIX | **Validated** (2026-11-24): ADR-021 accepted (OD-18); R-DEP delegation recorded in `docs/security/SOD_MATRIX.md` §16 | |
| A-09 | Supabase features exist (SAML, PITR, Queues, pg_cron, file ceiling, Vault) | P1 | VC-01, VC-02, VC-04, VC-06 | Open (part) (rev P5c): SAML on Pro and Team, PITR on all compute sizes, 500 GB file ceiling read on the vendor pages (2026-12-09); Cron is **Beta** and Queues **Public Alpha**, both outside the Enterprise SLA (R-70); Vault not read. Queues or `ops.job` for V2-R0 is an owner decision (RA3-06) | HI |
| A-10 | Crypto-shredding acceptable for erasure in backups (UK GDPR, EU GDPR, UAE PDPL) | P1 | Legal | Accepted as DRAFT by the owner (OD-29); counsel review before the first sale | HI |
| A-11 | Postgres handles launch schema count | P1 | J-PERF | Open (CR-1) | HI |
| A-12 | A payment route exists for a Pakistan entity | P1 | 2I | **Validated for bank transfer** (OD-01); MoR and PSP open (A-56) (rev P3) | |
| A-13 | Vercel serverless is enough; jobs on Supabase scheduling | P1 | VC-01, VC-10 | Open (part) (rev P5c): function duration confirmed (VC-10, 300 s default, 800 s maximum); Cron is Beta. V2-R0 job-tick spike | HI |
| A-14 | Health customers make Selvara a processor of special-category data | P1 | Legal | Accepted as DRAFT by the owner (OD-29); counsel review before the first sale | HI |
| A-15 | Shared cell holds 300 schemas within NFRs on Large or below | 2A | J-PERF | Open (CR-1 provisional value) | HI |
| A-16 | Cell Postgres ≥ 16 (`INHERIT FALSE, SET TRUE`) | 2A | VC-05 | Open (rev P5c): no page names the default (VC-05, third pass); checked at project creation (runbook C1) | HI |
| A-17 | Data API can be disabled or expose no schemas | 2A | VC-03 | **Confirmed by vendor documentation, not tested** (rev P5c): VC-03 confirmed from the documentation sources (D, 2026-12-08); the F-ISO-15 grants and the daily config probe stay | HI |
| A-18 | Typical tenant under 1 GB database and 20 GB files in year one | 2A | Telemetry | Open | |
| A-19 | External cloud account acceptable for KMS, scanner and off-site copies | 2H | Owner | **Validated** (OD-02) (rev P3) | |
| A-20 | PITR into a new project is possible (restore path B) | 2H | VC-02 | **Validated with caveats** (VC-02, owner 2026-11-24): paid plans, Beta, project-wide; single-tenant restore extracts one schema from the copy, with restore hygiene (ADR-004 V-004-17) (rev P5b) | HI |
| A-21 | Off-site footprint about 16 GB per tenant | 2H | Telemetry | Open | |
| A-22 | Management API can change network restrictions per job run | 2H | VC-20 (new) | Open | |
| A-23 | KMS multi-Region replica keys available and covered by shredding | 2H | VC-14 (new); F-K-10 | **Validated** (VC-14, owner 2026-11-24, AWS KMS): multi-Region replicas available, USD 1 a month each; key policy per replica; H-DR-G stays a fallback (OD-20) (rev P5b) | HI |
| A-24 | Two people acknowledge an S1 page within 15 min, 24/7 (or business hours accepted) | 2H | Owner (DU-29) | **Closed** by owner decision OQ-22 (24/7 for S1, business hours otherwise; DU-29 closed). Operability with two people still depends on the deputy approver R-DEP (P4-A3-19, owner action) and the paging drill before the first external tenant (2H H-9.3) (rev P5) | HI |
| A-25 | 28 frameworks; 3 authored new; reference by id and title without a licence | 2B | OQ-15, OD-09 | **Closed** (OQ-15: 25 frameworks; licensing part moves to OD-09 / DU-25) (rev P3) | |
| A-26 | Per-schema owners, forced RLS, FKs to `ref`, `migrator` in thousands of roles all fine | 2B | J-PERF spike | Open | HI |
| A-27 | Seconds of lag between `memberships` and `member_profile` acceptable | 2B | 2A review | Closed (2A A-RT-07: authorisation always reads `cp`) (rev P3) | |
| A-28 | `ks` holds one key per subject at acceptable cost and latency | 2B | J-PERF (DU-28) | Open; keys live only in `ks` (DA-04), so file-key lookups add to the load (X1 U-6) (rev P3) | HI |
| A-29 | Control-plane identity fields encrypted with a platform key | 2B | 2A/2F | Closed: E1 under the platform DEK F-K-31 wrapped by the platform KEK F-K-30 (DA-05) (rev P3) | |
| A-30 | Policy bodies up to 200,000 characters | 2B | Product (DU-33) | Open | |
| A-31 | Changing risk criteria is four-eyes | 2B | 2E | Closed (2D D-K19 `risk.criteria`); SOD_MATRIX update pending | |
| A-32 | Interested parties are organisations or roles | 2B | Product (DU-33) | Open | |
| A-33 | DSR deadlines per jurisdiction as reference data | 2B | Legal | Open | |
| A-34 | No tenant custom fields in the MVP | 2B | Product (DU-33) | Open | |
| A-35 | Vercel serves SCIM and webhooks within IdP timeouts | 2C | J spike; VC-10 | Open | |
| A-36 | HMAC `t=,v1=` format accepted | 2C | Owner (DU-33) | Open | |
| A-37 | pgmq, pg_cron and pg_net available on the plan | 2D | VC-01 | Open (duplicate of A-09 part); (rev P5c) Queues Public Alpha and Cron Beta confirmed on the vendor pages; see A-09 | HI |
| A-38 | KMS scheduled deletion with evidence logs | 2D | VC-14 | Open | |
| A-39 | Two super admins respond within approval TTLs (24 to 72 h) | 2D | Owner | Open (A-08 validated; responsiveness not); treatment: deputy approver R-DEP (P4-A3-19, owner action) and the `ks` recovery path (ADR-015 point 7) (rev P5) | |
| A-40 | Supabase MFA: TOTP and phone, no recovery codes, WebAuthn not GA | 2E | VC-06 | **Still holds for hosted projects** (VC-06 second pass, 2026-12-08): the docs list TOTP and phone only and call passkeys "Experimental"; WebAuthn MFA sits behind a flag in the supabase/auth source. Revisit when it is documented for hosted projects | |
| A-41 | Supabase SAML on the chosen plan, providers per tenant in number | 2E | VC-06 | Open (part) (rev P5c): SAML 2.0 on Pro and above, 50 SSO users included (VC-06, read 2026-12-09); the number of SAML providers per project is not stated | HI |
| A-42 | IdPs send an MFA indication often enough | 2E | First customers | Open | |
| A-43 | Two super admins plus custom-role staff meet approval TTLs | 2E | Owner | Open (duplicate of A-39) | |
| A-44 | External roles cannot be customised in this release | 2E | Owner (DU-33) | Open | |
| A-45 | Vercel OIDC federation to the cloud for both projects | 2F | VC-10 | **Confirmed by vendor documentation, not tested** (rev P5c): `AssumeRoleWithWebIdentity` from Vercel OIDC, `sub` pinned to project and environment, all plans (VC-10, vendor page read 2026-12-09) | HI |
| A-46 | Data API exposes no schema; GraphQL off; pgaudit and log drains on plan | 2F | VC-03, VC-09 | Partly validated (rev P5c): Data API off (VC-03), pgaudit at role level and log drains on Pro and above (VC-09, read 2026-12-09). Open: `misc_set` is not documented by Supabase (runbook B7) and GraphQL off is not read | HI |
| A-47 | Storage objects not in database backups | 2F | VC-04 | **Confirmed by vendor documentation, not tested** (rev P5c): "Database backups do not include objects you store via the Storage API" (VC-04, vendor page read 2026-12-09); the certificate states the provider window | HI |
| A-48 | KMS cross-account grants with encryption-context conditions; session tags in key-policy conditions (ISO-HARD, F-ISO-40) | 2F | VC-21, VC-23, VC-24 (rev P5) | Partly validated (VC-21, owner 2026-11-24): cross-account grants with encryption-context constraints confirmed on AWS (symmetric keys); session tags (VC-23) and the log join (VC-24) still open (rev P5b). (rev P5c) VC-23: policy variables documented in key policies, PrincipalTag form not shown; VC-24 read; runbook B3 (with the explicit Deny statements, RA3-04) and B4 still to run | HI |
| A-49 | Compliance-mode object lock and RFC 3161 TSA available in `R1` | 2F | VC-22 (new) | Open: VC-22 not confirmed (owner 2026-11-24): object lock compliance mode exists, `R1` availability unchecked; no AWS-native RFC 3161 TSA, so two external TSAs (ADR-013) (rev P5b) | |
| A-50 | Field encryption keeps latency within the 2J budget | 2F | J-PERF | Open | |
| A-51 | PITR and daily-backup windows can be set and evidenced per project | 2G | VC-19 (new) | **Validated** (VC-19, owner 2026-11-24): daily 7/14/30 days by plan; PITR replaces daily backups with 7/14/28 days; project deletion removes backups (rev P5b) | HI (certificate residual window) |
| A-52 | Selvara is a processor (not joint controller), including AI | 2G | Counsel | Accepted as DRAFT by the owner (OD-29); counsel review before the first sale | HI |
| A-53 | Pseudonymising `control.identities` while keeping ids in logs meets erasure | 2G | Counsel (DU-26) | Open | |
| A-54 | A MoR takes the controller role for the sale | 2G | Counsel | Open (only if MoR chosen) | |
| A-55 | Stripe excludes Pakistan; includes UAE, US, UK | 2I | VC-07 | Open | |
| A-56 | A MoR or PSP will onboard `ENT-PK` | 2I | VC-11 | Open | |
| A-57 | B2B only | 2I | Owner (DU-31) | Open | |
| A-58 | 5 minutes of meter lag acceptable | 2I | Owner (DU-32); J H11 | Open | |
| A-59 | External roles are not paid seats | 2I | Owner (DU-15) | Open | |
| A-60 | CI runs the Supabase Postgres image as a service; 500 schemas a safe provisional threshold | 2J | Spike; J-PERF | Open; **threshold clause superseded by CR-1 (300)** (DA-10) (rev P3) | HI |
| A-61 | Staging and perf cells plus test KMS affordable | 2J | Owner (DU-08) | Open | |
| A-62 | J-7.1 tenant and traffic profile representative | 2J | First 20 paying tenants | Open (profile to fix, P3-X3-12) | HI |
| A-63 | Pooler keeps `SET LOCAL` semantics; role-change log available | 2J | VC-09 | Open (rev P5c): `SET ROLE` is logged under pgaudit `MISC_SET` (pgaudit README), which Supabase does not document; local test only (VC-28). Runbook B7 and J-ISO on the Supabase image | HI |
| A-64 | 2E and 2C deliver machine-readable matrix and registry | 2J | DU-11 | Open | |
| A-K1 | AI-assisted engineering delivers V2-R0 in an acceptable time | 2K | Measure after V2-R0 | Open | |
| A-K2 | External pen tester available before V2-R6 | 2K | Owner | Open | |

**High-impact assumptions not yet validated (rewritten rev P5c, 2026-12-09, after the three vendor passes).** Gate criterion G3 needs each to be validated or explicitly accepted. The owner acceptance table is drafted in [phase5/P5-owner-acceptance-drafts-2026-12-09.md](phase5/P5-owner-acceptance-drafts-2026-12-09.md), section (a).
- **Supabase platform:** A-09 and A-37 (Queues Public Alpha, Cron Beta; Queues or `ops.job` decision, RA3-06); A-13 (job tick); A-16 (Postgres version, at project creation); A-26 (role and catalogue scale); A-41 (number of SAML providers); A-46 (`misc_set`, GraphQL off).
- **Capacity (measurement at the V2-R0 exit, CR-1):** A-07, A-11, A-15, A-60, A-62; A-28 (`ks` sizing, DU-28).
- **Keys:** A-48 (session tags and log join; runbook B3, B4).
- **Detection:** A-63 (role-change log; runbook B7).
- **Legal:** A-05, A-10, A-14, A-52 are accepted as DRAFT by the owner (OD-29); counsel before the first sale; risk R-68. They meet G3 with conditions (RA3-09).
- **No longer in this list:** A-20, A-23 and A-51 (Validated, rev P5b); A-17, A-45 and A-47 (Confirmed by vendor documentation, not tested, rev P5c; listed for owner acceptance in P5-owner-acceptance-drafts-2026-12-09.md); A-24 (closed by OQ-22). A-39 (not HI) depends on the deputy approver.

<details><summary>List as it stood before rev P5c</summary>

- **Supabase platform:** A-09, A-37 (Queues and cron); A-16 (PG16); A-17 and A-46 (Data API off); A-20 (PITR to a new project); A-26 (role and catalog scale); A-51 (backup windows).
- **Capacity:** A-07, A-11, A-15, A-60, A-62 (capacity and profile); A-28 (`ks` sizing).
- **Keys:** A-23 (KMS replicas); A-48 (cross-account KMS); A-47 (Storage outside backups); A-45 (OIDC federation).
- **Identity:** A-41 (SAML tier).
- **Detection:** A-63 (role-change detection).
- **Operations:** A-24 closed by OQ-22 (rev P5); responsiveness A-39 (not HI) depends on the deputy approver.
- **Legal:** A-05, A-10, A-14, A-52.
</details>


## Phase 3 status changes

| ID | Change | Source |
|---|---|---|
| A-08 | Superseded by A-08b (ADR-021, owner instruction OD-16 of 2026-11-24) (rev P5) | OQ-12; OD-16 |
| A-19 | Validated: external cloud account accepted | OD-02 |
| A-25 | Closed: 25 frameworks; licensing moves to OD-09 and DU-25 | OQ-15 |
| A-29 | Closed: control-plane fields use the platform key | DA-05 |
| A-60 | Threshold clause superseded by CR-1 | DA-10, P3-X3-01 |
| A-07, A-11, A-15, A-60 | Merged under capacity rule CR-1 (DU-01) | P3-X3-01 |
| A-37, A-43 | Duplicates of A-09 (part) and A-39; kept as aliases | P3-X3-28 |
| A-24 | Closed against OQ-22 (rev P5) | OQ-22, readiness evidence §1.1 (P4-A1-09) |

## Vendor facts to verify (OD-14) (rev P5)

OD-14 makes the owner verify every vendor fact against the vendor's own documentation before the Phase 5 gate; the design session cannot reach the vendor sites. **VC-01 to VC-22** are in [P3-X3 §2.7](phase3/P3-X3-nfr-registers.md) (read-only evidence: fact, dependent items, fallback). The rows below continue that list with every Phase 4 "(verify)" item that readiness evidence §3 found missing from it, plus the Auth deletion behaviour asked for by the offboarding alignment (VC-27). Record each result here (and in P3-X3 when it is next revised): "Confirmed", "Fails: fallback applied" or "Partly: …", with the source and date. Where a fact fails, the fallback applies without a new design decision unless the row says otherwise.

### Results recorded (owner, 2026-11-24) (rev P5b)

The owner checked the seven gate-priority facts against vendor documentation. Results, with the design effect; the detail is in ADR-003, ADR-004, ADR-013 and ADR-020.

| VC | Result | Effect |
|---|---|---|
| VC-02 | **Confirmed with caveats:** restore into a new project from physical backups or PITR (exact time); paid plans; Beta (a blog says Public Alpha); database-only copy needing manual reconfiguration; `pg_cron` and `pg_net` jobs run as soon as it completes; custom role passwords not in backups; Storage objects not in database backups; project-wide | Path B kept with restore hygiene (ADR-004 V-004-17); single-tenant restore extracts one schema; risk R-67 (Beta status) |
| VC-13 | **Partly confirmed:** Supabase 99.9% on Enterprise only (SLAs only for Enterprise customers); Vercel 99.99% on Enterprise only, credits 10% (99.1 to 99.98%), 25% (95 to 99%), 50% (below 95%); "Pro has no SLA" for Vercel is from a third party (confirm with Vercel); Supabase credit schedule not opened (a third-party figure of 10 to 30%, capped at 20% of annual fees, is unverified). Composite of both Enterprise SLAs about 99.89% | No contractual vendor backing on Pro or Team. SLA set to 99.0%, configurable, by OD-23 (ADR-020); R-65 updated |
| VC-14 | **Confirmed (AWS KMS):** multi-Region replicas in the same partition, managed independently; USD 1 a month per primary and per replica plus requests; default 10 replicas per primary (third-party source); imported material must be imported into each replica; not in a custom key store; key policy not synchronised | Replicas are the primary design; H-DR-G a fallback (OD-20); per-replica key policy in IaC (V-004-19) |
| VC-16 | **Half confirmed:** WAL archived every 2 minutes by default (sooner under load, not when idle), so the PITR RPO is about 2 minutes; without PITR up to a day. No published restore duration | RPO about 2 minutes with PITR; RTO measured by a timed test restore at the V2-R0 gate (V-004-18) |
| VC-19 | **Confirmed:** daily backups 7 days (Pro), 14 (Team), up to 30 (Enterprise); PITR replaces daily backups, 7, 14 or 28 days; project deletion removes its backups, including in S3 | Certificate cites the provider window; the 7-day PITR window fits the 8-day bound |
| VC-21 | **Confirmed on AWS, not on Supabase:** cross-account grants constrained by encryption context (not for asymmetric or HMAC keys); `kms:EncryptionContext` and `kms:CallerAccount` in policies; other condition types not checked. No documented customer-managed key support inside Supabase | BYOK stays application-level envelope encryption (ADR-003), which needs no Supabase feature |
| VC-22 | **Not confirmed:** S3 Object Lock compliance mode exists (Batch Operations can apply it); availability in `R1` unchecked; no AWS-native RFC 3161 TSA | Check the AWS regional table; anchor with two external TSAs (ADR-013) |

**Still to verify (superseded 2026-12-08):** see "Results recorded 2026-12-08" below; what remains open is listed there.

Gate priority (readiness evidence §3): VC-02, VC-13, VC-14, VC-16, VC-19, VC-21, VC-22, then VC-23 to VC-29, then the rest.

### Results recorded 2026-12-08 (design authority, OD-30)

Method: public documentation only, read on 8 December 2026. The vendor documentation hosts (supabase.com, vercel.com, stripe.com, docs.aws.amazon.com) could not be opened from the design session (network allowlist), so findings come from: search-engine extracts of the vendors' own pages (marked **S**), the documentation sources in the supabase/supabase repository that the published pages are built from (**D**), and vendor or upstream source code (**C**). Third-party sources are marked **3P**. Results are working findings, not a vendor confirmation; an item marked "spike" needs a test before V2-R0.

| VC | Result | Finding | How read | Design follow-up |
|---|---|---|---|---|
| VC-01 | Partly confirmed | Queues (pgmq) is **Public Alpha**, Cron (pg_cron) **Beta**; at most 8 concurrent cron jobs, each up to 10 minutes; no published Queues limits | D, C | Keep the ADR-005 decision 7 table path ready while Queues is Alpha |
| VC-03 | Confirmed | The Data API can be switched off; then no auto-generated REST endpoint responds; "expose new tables" can be off | D | None (keep F-ISO-15 grants and the config probe) |
| VC-04 | Confirmed | Storage RLS can scope by first path segment; Storage objects are **not** in database backups; max upload Free 50 MB, Pro and Team 500 GB. New: bucket **object versioning** keeps earlier versions on delete | D | Deletion certificate: versioning off on tenant buckets, or purge noncurrent versions |
| VC-05 | Partly confirmed | Hosted supports Postgres 15 and 17; 17 appears to be the default for new projects (changelog extract only) | D, C, S | Check the version at project creation |
| VC-06 | Partly confirmed | SAML SSO on **Pro and Team** (50 SSO users included, then USD 0.015 each), not Free; custom OIDC providers supported; passkeys **Beta**. Source adds a WebAuthn MFA factor and recovery codes (A-40 likely outdated) | S, C | The Team uplift for SAML may be unnecessary (recompute H-C); keep Selvara-side passkeys while Beta |
| VC-07 | Partly confirmed | Pakistan **not** supported (no official listing; 3P guides agree); UAE supported (Stripe newsroom); US and UK supported but not read on the live list | S, 3P | Stripe off for `ENT-PK`; bank transfer stays (OD-01) |
| VC-08 | Partly confirmed | Supabase Pro USD 25, Team USD 599 (each with USD 10 compute credit); Micro about USD 10, Small 15, Medium 60, Large 111 a month; PITR 7/14/28 days USD 100/200/400 a month per project. Vercel Pro USD 20 a month with 1 deploying seat and USD 20 usage credit, extra seats USD 20. AWS KMS USD 1 per key (each multi-Region replica too), USD 0.03 per 10,000 symmetric requests | S, 3P | Recompute H-11; check whether PITR needs Small compute (3P says so) before planning `ks` and staging on Micro |
| VC-09 | Confirmed with limits | pgaudit available; lines reach Postgres logs and log drains (Pro and above). Settings **only at role level**; `pgaudit.log_parameter` not supported | D | Set pgaudit on the login roles (role settings apply at connect, not after `SET ROLE`) |
| VC-10 | Confirmed | Vercel OIDC federation to AWS (`AssumeRoleWithWebIdentity`); streaming supported; Pro and Enterprise default 300 s, maximum 800 s (a 30-minute Beta exists) | S | None |
| VC-11 | Not confirmed | Paddle, Lemon Squeezy and 2Checkout seller-country lists could not be read in full; nothing official names Pakistan either way. Lemon Squeezy is reported (3P) to be moving to Stripe Managed Payments | S, 3P | **Owner:** ask Paddle sales; bank transfer stays meanwhile (R-51) |
| VC-12 | Partly confirmed | ISO/IEC 27001:2022 clauses 4 to 10; Annex A 93 controls in 4 themes (A.5 to A.8: 37, 8, 14, 34). ISO/IEC 27005:2022 edition 4, October 2022; clause numbers from 3P summaries only | S, 3P | Cite Annex A as A.5.x to A.8.x; check 27005 clause numbers in ISO's preview before quoting |
| VC-13 (rest) | Confirmed | Supabase Enterprise SLA 99.9% per product per month; credits 10% / 15% / 20% / 30% of the affected service's monthly fee, capped at 20% of 12 months' fees, sole remedy. Vercel publishes an SLA for **Enterprise only** (99.99%) | D, S | None (OD-23 objective stands) |
| VC-15 | Confirmed | Pool size per (user, database, mode). Default pool / max clients: Micro 15/200, Small 15/400, Medium 15/600, Large 20/800, XL 20/1,000, 2XL 25/1,500, 4XL 32/3,000 | D | Many `cp` roles multiply server connections: consolidate the `cp` roles or size up |
| VC-17 | Not confirmed | No server-connection lifetime or recycle setting in Supavisor; the dedicated PgBouncer's `server_lifetime` is read-only | D, C | Lower `T` (CR-1) |
| VC-18 | Confirmed | `pg_stat_statements` records the current user, which `SET ROLE` changes; `pg_stat_statements.max` settable 100 to 45,000 via the Management API | C, D | Raise `max` for many tenant roles |
| VC-20 | Confirmed (parts Beta/Alpha) | Management API: network restrictions (apply Beta, add/remove Alpha), compute and PITR add-ons, pooler settings, Postgres config | D | None; note the Alpha and Beta endpoints in IaC |
| VC-22 (rest) | Partly confirmed | Object Lock (compliance mode) available "in all AWS Regions" (2018 launch post), no current table naming eu-central-1. An ACM `CreateTimeStamp` (RFC 3161) action appears in the IAM reference, while an AWS blog says there is no managed TSA. Supabase bills shared-pooler traffic as egress (250 GB uncached plus 250 GB cached on Pro and Team; USD 0.09 / 0.03 per GB over) | S, D | Spike: test bucket in `R1`. Keep two external TSAs (ADR-013) until ACM timestamping is confirmed. Recompute egress (H-C-04) |
| VC-23 | Partly confirmed | `kms:EncryptionContext:<key>` and `aws:PrincipalTag` both exist; AWS shows them combined in an identity policy, not in a key policy | S | Spike: test a key policy; per-tenant grants remain the fallback |
| VC-24 | Partly confirmed | CloudTrail KMS events carry the encryption context and the session name (in the assumed-role ARN); session tags appear on the AssumeRole event, not on later KMS events | S | Detector joins KMS events to their AssumeRole event, or the session name carries the tenant key |
| VC-25 | Confirmed (general) | RDS and Aurora PostgreSQL support SECURITY DEFINER functions and custom schemas; no true superuser (`rds_superuser`) | S | Test the `ks` migrations on RDS |
| VC-26 | Confirmed | Lifecycle expiry is asynchronous with no completion bound (can lag by days) | S | None: the 15-minute deletion job is already primary (F-K-44) |
| VC-27 | Partly confirmed | Hard delete cascades to identities, sessions, MFA factors, challenges, AMR claims, one-time tokens and passkeys. **Gaps:** `refresh_tokens` rows without a session are not removed; `audit_log_entries` rows are **kept**, and the delete writes a new entry with the user's id, email and phone | C | **Required:** the purge job (D-80a) deletes the user's `audit_log_entries` by payload user id (including the deletion entry) and orphaned `refresh_tokens` by `user_id` |
| VC-28 | **False** | pgaudit FUNCTION class skips catalog functions, so `set_config()` is never logged under FUNCTION; the enclosing statement is logged under READ/WRITE | C | Rely on the F-ISO-03 post-assertions; log READ/WRITE (or `log_statement`) on the login roles |
| VC-29 | Partly confirmed | Storage verifies project JWTs, including tokens signed with an imported key; Storage RLS can read `auth.jwt()`; no documented example of a custom claim in Storage RLS | D | Spike; keep the `storagebroker` fallback until it passes |
| VC-30 | Confirmed, with a change | ASVS 4.0.3 (28 October 2021), IDs chapter.section.requirement, cite as `v4.0.3-x.y.z`; levels L1 to L3. **ASVS 5.0.0 released May 2025** with renumbered chapters | S | Cite with the version prefix; decide whether to remap the 266-row annex to 5.0 |
| VC-31 | Confirmed | New passwords: bcrypt, cost 10 (not configurable) | C | Row stays Partial unless the ASVS owner accepts cost 10; MFA everywhere as designed |
| VC-32 | Partly confirmed | TOTP secrets are encrypted at rest only if the service's database-encryption setting is on; never readable after enrolment. Hosted setting undocumented | C | Keep Selvara-side TOTP (F-K-31) until Supabase confirms the hosted setting |
| VC-33 | **False** (very likely) | Let's Encrypt ended OCSP (responders off 6 August 2025), so there is nothing to staple for those certificates | S | Row stays Partial; revocation relies on CRLs and short-lived certificates |
| VC-34 | Partly confirmed | Vercel overwrites `x-forwarded-for` "to prevent IP spoofing"; `x-real-ip` and `x-vercel-forwarded-for` carry the same value | S | Key on `x-real-ip`; keep "as reported" labels |
| DU-06 (email) | Partly confirmed | Amazon SES has eu-central-1 endpoints. Since 19 November 2026 "Global Shared Delivery" is on by default for new Regions and may send from IPs in other Regions, though mail is "accepted, processed, and logged" in the sending Region | S | If SES is chosen: opt out of Global Shared Delivery for residency, or record the gap |

**Still open after this pass:** spikes before V2-R0 (VC-22 test bucket and ACM timestamping, VC-23 key policy, VC-24 real CloudTrail records, VC-25 `ks` on RDS, VC-29 Storage claim); owner asks (VC-11 Paddle; VC-07 the live Stripe list for US, UK and UAE); VC-05 checked at project creation; VC-17 has no setting (fallback applies). Every **S** finding should be re-read on the vendor page once those hosts are reachable.

### Second pass recorded 2026-12-08 (desk review results, DRAFT)

Source: a DRAFT results file from a desk review. It used web search, vendor source repositories and a local PostgreSQL 16 sandbox, and no vendor accounts. Grades: **Confirmed** = the vendor's page, or the vendor's own docs or code repository; **Partly** = a search extract or a third-party source; **Local test** = run on local Postgres, which is not "Verified". No spike has been Verified, so the readiness gate does not move on this pass. The table above stays as it was; this table supersedes it where they differ.

| VC | Result | Finding | Design follow-up |
|---|---|---|---|
| VC-04 | Confirmed (repo) | Storage object versioning exists (public alpha), set per bucket, default `DISABLED`. Once enabled it can be suspended but **never returned to disabled**. `select` policies also expose noncurrent versions, and a normal delete keeps them. Noncurrent versions are removed by version id, by lifecycle policy (runs about daily) or by `emptyBucket`. The S3 protocol does not support versioning. Upload limits 50 MB / 500 GB / 500 GB as recorded | Versioning stays disabled on every bucket (**OD-31**) |
| VC-07 | Confirmed | The Stripe country list includes the US, the UK and the UAE; Pakistan is not listed | Closes the "live Stripe list" part of the owner ask; the entity choice (E2) stays open |
| VC-08 | Confirmed (repo), one correction | Prices as recorded, except Large compute is about **USD 110** (not 111). The docs say PITR is available **on all compute sizes**, which contradicts the third-party claim that it needs Small | Plan `ks` and staging on Micro with PITR, subject to the dashboard check (C3) |
| VC-22 (egress) | Confirmed (repo) | Shared-pooler traffic is billed as egress: 250 GB uncached plus 250 GB cached on Pro and Team; USD 0.09 / 0.03 per GB over | Recompute egress (H-C-04) as already noted |
| VC-22 (TSA) | Partly | No AWS-managed RFC 3161 TSA; an AWS Security Blog post says to use a third party or run your own | Two external TSAs (ADR-013) stand |
| VC-30 | Confirmed (repo) | ASVS 5.0.0 tagged 2025-05-30; 4.0.3 (2021-10-28) still published | As before |
| DU-06 (SES) | Confirmed (vendor page, copy dated 2026-12-06) | Global Shared Delivery is on by default for accounts that **start using SES in a Region on or after 19 November 2026**. Mail is still accepted, processed and logged in the sending Region. Opt out with `PutAccountDeliveryAttributes` or `SharedPoolDeliveryMode=REGIONAL`, at account and configuration-set level | If SES is chosen: set `REGIONAL` in infrastructure code and check it with `GetAccount` in the release checks |
| VC-01 | Partly | Queues Public Alpha confirmed. The cron limits of 8 concurrent jobs and 10 minutes are **recommendations, not hard limits**. Cron "Beta" not confirmed | Treat 8 and 10 as design limits we impose |
| VC-06 | Partly | SAML (Pro and Team, 50 included, then USD 0.015) and custom OIDC confirmed. The docs call passkeys "Experimental". WebAuthn MFA sits behind a flag in the code, and the docs list only TOTP and phone | A-40 is not yet outdated: keep Selvara-side passkeys and WebAuthn |
| VC-11 | Partly (3P) | Pakistan is reported as **not** on Paddle's unsupported-seller list, and Paddle may bar human services such as consulting. Lemon Squeezy is reported closed to new sellers | **Owner:** Paddle's written answer (E1) still needed |
| VC-27 | Code read (as before) | The deletion writes a `user_deleted` entry holding `user_email` and `user_phone`, and the entry's actor is the admin | The purge job matches the user id anywhere in the payload text, not only the actor field (D-80a) |
| VC-28 | **False**, local test (PG 16, pgaudit) | A plain `SELECT set_config(...)` is **not** logged. A `DO` block **is** logged with its full text, including the value | Fixes accepted (**OD-32**): non-catalog wrapper with a hashed `raise log` line, no tenant key in statement text, post-assertions stay the control. To be tested in B7 |
| VC-25 | Local test | The first B5 script could pass while the function stayed owned by the admin user, because a non-superuser cannot `alter ... owner to` a role it cannot `SET ROLE` to (PG 16 and later) | Runbook B5 corrected: objects are created as `ks_owner`, with ownership checks. The `ks` migrations must follow the same pattern |
| VC-23 | Review (untested) | An Allow condition alone does not bind tenants while the root statement lets IAM policies grant KMS use | Runbook B3 adds explicit Deny statements and cross-tenant tests. Open design question: who may set the `tkey` session tag |
| VC-29 | Review (untested) | With asymmetric signing keys the private key cannot be extracted; an imported key lets its holder mint any role, including `service_role` | Prefer the Custom Access Token Hook. A self-held key needs a custody decision. Runbook B6 updated |
| F7 (function region) | Owner statement 2026-12-08 | The review noted Vercel Functions default to `iad1` (US). The owner states the Vercel project's function region in use is **Frankfurt (`fra1`)**, and the Supabase project is in Frankfurt too. The region is set in the Vercel project settings; on 2026-12-08 `front-end/vercel.json` had no `regions` pin. (rev P5c, 2026-12-09) Stale: `regions: ["fra1"]` is now pinned in `front-end/vercel.json` (PR #270) | Residency holds by project setting. Owner approved pinning `regions: ["fra1"]` in `front-end/vercel.json` (2026-12-08), so the region no longer depends on the dashboard setting alone |

### Third pass recorded 2026-12-09 (vendor pages read directly, DRAFT)

The vendor documentation hosts are now reachable, so this pass re-read the facts on the vendors' own pages (2026-12-09). Full tables with URLs: [phase5/P5-crosscheck-2026-12-09.md](phase5/P5-crosscheck-2026-12-09.md); DU-06: [phase5/P5-du06-comparison-2026-12-09.md](phase5/P5-du06-comparison-2026-12-09.md). Grades: a fact read on the vendor's page is **Confirmed (read 2026-12-09)**. Nothing is "Verified": the spikes (runbook B1, B3 to B7) have not run. This table supersedes the two tables above where they differ.

**Corrections and contradictions**

| VC / item | Result | Finding | Design follow-up |
|---|---|---|---|
| VC-08 (KMS) | Corrected | KMS charges USD 1 a month for each of the first two rotations of a key, on top of USD 1 a key, so a rotating key costs up to USD 3 a month. Key and request prices confirmed | Recompute H-11 with rotation |
| VC-08 (Supabase) | Corrected | Large compute: USD 110 on the pricing page, about USD 111 in the compute docs. PITR is available on **all** compute sizes (confirmed) | Use 110 to 111; Micro with PITR is fine (C3 still read in the dashboard) |
| VC-23 | Corrected | The KMS docs show a **key policy** using a policy variable as the value of `kms:EncryptionContext:<key>`, and IAM allows policy variables in resource policies. The exact `${aws:PrincipalTag/...}` form is not shown | B3 still tests it; better chance of passing than recorded |
| VC-22 (TSA) | Contradicted in part | The IAM Service Authorization Reference lists ACM `CreateTimeStamp` (RFC 3161), but the ACM API reference omits it and no user guide or announcement documents it | Not available as documented: two external TSAs stay (ADR-013) |
| VC-09 | Corrected | Supabase documents the classes read, write, function, role, ddl, misc and all; `misc_set` is not documented. Role-level settings only (the page also shows session-level `set`). `log_parameter` not supported (confirmed) | B7 checks that `misc_set` is accepted (OD-32, RA3-03) |
| VC-33 | Contradicted | Vercel uses Let's Encrypt; its encryption page still says it staples OCSP, but Let's Encrypt turned OCSP off on 6 August 2025 (confirmed) | Treat Vercel's stapling text as stale; a TLS scan settles it. Row stays Partial |
| VC-05 | Not found | No page names the default; the changelog implies 17, and Postgres 15 reaches end of life on Supabase around May 2026 | C1 at project creation |
| VC-31 | Partly | bcrypt confirmed; cost factor not stated on the docs | Unchanged |
| VC-32, VC-18 | Not found | Nothing on TOTP secret encryption at rest; the `pg_stat_statements.max` range is not on the docs | E5 to Supabase support; unchanged |
| VC-25 | Partly | RDS offers PostgreSQL 17 (and 18); the master user has `rds_superuser`, not superuser. SECURITY DEFINER neither stated nor restricted | B5 tests it |
| VC-28 | Not found | Neither the pgaudit README nor Supabase's page says whether catalog functions are logged under FUNCTION (`log_catalog` concerns relations). The local test (2026-12-08) stays the only evidence | Unchanged: post-assertions stay the control (OD-32) |
| VC-11 | Confirmed, with an addition | Paddle bars pure consulting and advisory services | Sell Selvara as software; keep advisory services off Paddle |

**Confirmed on the vendor's page:** VC-01 (Queues Public Alpha, Cron Beta, 8 jobs and 10 minutes are recommendations), VC-04 (versioning as recorded), VC-06 (SAML on Pro and Team, passkeys pre-GA, MFA factors TOTP and phone only), VC-07 (Stripe), VC-10, VC-12 part (A10 still manual), VC-13 (Enterprise SLA only; Pro and Team none), VC-15, VC-22 (Object Lock in eu-central-1, also on existing buckets), VC-24, VC-26, VC-34, DU-06 SES Global Shared Delivery.

**New points for the design**

| Area | Finding (vendor page, 2026-12-09) | Design follow-up |
|---|---|---|
| Deletion (VC-27) | Supabase cannot delete an Auth user who still owns Storage objects. The Auth audit log also goes to Supabase's log storage (7 days on Pro, 28 on Team), which a purge cannot clear; the `auth.audit_log_entries` table is optional | D-80a deletes or reassigns the user's objects first; the deletion certificate states the log-storage retention; consider turning off the database copy |
| Versioning (OD-31) | `emptyBucket` can take up to an hour and is capped at 200,000 objects counting versions; lifecycle rules run about daily and are public alpha | Supports OD-31 (keep versioning off) |
| SLA (VC-13) | The Enterprise SLA excludes Beta and Alpha products (Cron, Queues, Auth Hooks, object versioning) and Postgres versions older than the two latest majors; Storage and the pooler are measured per region | Auth Hooks being Beta affects the RA3-05 hook path; record in ADR-020 |
| Isolation | Network restrictions do not cover PostgREST, Storage or Auth over HTTPS. Storage takes a pool slot. Storage signed URLs use their own key, not rotated with the Auth keys | Record in 2F; key rotation runbook covers signed-URL keys separately |
| Residency (OD-28) | Choose Supabase region `eu-central-1` explicitly ("Europe" can mean London or Zurich). Vercel Routing Middleware runs globally; functions default to `iad1`, so the `fra1` pin is needed, and a per-function `regions` overrides it | Project creation checklist; a check that no function sets its own region |
| Cost | Supabase Logs move to usage-based pricing (grace period to early 2027); log drains USD 60 a drain a month plus USD 0.20 per million events; phone MFA USD 75 a month; Vercel Pro Auto Approval turns committers into paid seats | Recompute H-11 and the pgaudit volume; switch off Vercel Auto Approval |
| VC-24 | CloudTrail carries `sourceIdentity` on later service events | Consider setting `sourceIdentity` so the detector needs no AssumeRole join |

**Assessment findings confirmed by the documentation:** RA3-03 (pgaudit logs `SET ROLE` under `MISC_SET`; the ROLE class covers only GRANT, REVOKE and CREATE, ALTER, DROP ROLE), RA3-04 (the root statement lets IAM policies grant key use; an explicit Deny overrides any Allow; `StringNotEquals` with an absent key evaluates true, so the Deny fails closed; role chaining is capped at one hour) and RA3-11 (changing an owner needs the right to `SET ROLE` to the new owner; roles a CREATEROLE non-superuser creates are granted back with SET FALSE). The fixes are in the cross-check file and are carried out in the documentation pass.

**DU-06 (draft recommendation, owner to decide):** email **Amazon SES in eu-central-1** (55/60; the only candidate stating storage and processing in Frankfurt in writing; about USD 1 a month at 10,000 emails). Monitoring **AWS CloudWatch in eu-central-1** (56/60; about USD 4 a month at 5 GB), runner-up **Sentry EU** (48/60) for error tracking, which holds account metadata in the US and fails if OD-28 covers account metadata. Ruled out on residency: SendGrid, Mailgun (no country stated on the reachable pages), Brevo, Postmark, Better Stack.

| VC | Fact to verify | Design items that depend on it | Fallback if false | Result (owner) |
|---|---|---|---|---|
| VC-23 | The chosen KMS supports session tags (or equivalent principal attributes) in key-policy conditions, together with an encryption-context condition | 2F F-ISO-40 (ISO-HARD a), F-D-14; ADR-002 decision 9; A-48; J-ISO-50 to J-ISO-58 | Per-tenant KMS grants created at provisioning with an `EncryptionContextEquals {tkey}` constraint, used only by `keysvc`; or a separate `keysvc` identity that accepts only a router-signed tenant assertion. With neither, the mismatch detector (VC-24) is the only control, and the residual is stated as such under OD-15 | (rev P5c) Partly: see "Results recorded 2026-12-08" and the third pass (policy variables documented in key policies). Spike B3 not run |
| VC-24 | The KMS audit log records the encryption context, session tags and session name per call, and the SIEM can join it with the router span log | 2F F-ISO-43 (tenant-mismatch detector), F-M-19; F-DR-08 (DU-06) | A job every 5 minutes in `workloads-prod` joins the raw logs; detection latency rises from about 5 minutes to about 10 | (rev P5c) Confirmed (read 2026-12-09); `sourceIdentity` option. Spike B4 not run |
| VC-25 | Interim `ks` restore target if the Supabase organisation is lost: a managed Postgres in the cloud account (DR region) can host the `ks` schema and its SECURITY DEFINER functions | 2F F-K-45; 2H H-KS-08; ADR-004 V-004-10; J-KSS | A self-managed Postgres on a virtual machine in the DR region, built by IaC from the `ks` migrations; it needs no provider-specific feature. RTO objective restated if the build takes longer than 4 h | (rev P5c) Partly; local test found the ownership defect (second pass, RA3-11). Spike B5 not run |
| VC-26 | Object-lock lifecycle deletion lag: how soon after lock expiry the provider deletes an object under a lifecycle rule | 2H H-BK-08; 2F F-K-44, F-D-13; the 8-day destruction bound; certificate D-12e | The 15-minute deletion job is the primary mechanism and lifecycle only the backstop (F-K-44); the certificate states "8 days plus the observed job latency" | (rev P5c) Confirmed (read 2026-12-09): lifecycle expiry has no completion bound; fallback is already the design |
| VC-27 | Supabase Auth admin delete (`auth.admin.deleteUser`, hard delete) removes the user and cascades to `auth.identities`, `sessions`, `refresh_tokens`, `mfa_factors`, `mfa_challenges`, `mfa_amr_claims` and `one_time_tokens`; and what happens to `auth.audit_log_entries` for that user (kept, anonymised or deleted) | 2B-classification §3.1 (deletion method ADM); 2D D-12a(7), D-80a; 2G G-OFF-04, G-SAR-06; J-AUTHER; certificate store list (2G G-6.3) | An explicit per-table purge: the `auth` purge job (D-80a) deletes every dependent row by `user_id` in the same run and verifies that zero remain; `auth.audit_log_entries` rows of the user are deleted by the purge job at the `sign_in_record` period, or immediately on erasure, and the certificate names the store (rev P5) | (rev P5c) Partly: code read plus two new points (third pass: Storage objects first; Auth log storage retention) |
| VC-28 | pgaudit `FUNCTION` class logs nested built-in calls such as `set_config(...)` inside an expression, on Supabase | 2F F-ISO-06(5), F-AB-02; 2A A-RT-10(5); ADR-002 V-002-08; DU-09 | The log-independent post-assertions and response buffering of F-ISO-03 (already designed); `log_statement` as a secondary signal (VC-09) | (rev P5c) **False** (local test, second pass); fallback applies (OD-32 with the DA correction, RA3-03) |
| VC-29 | Supabase Storage accepts a per-request token with a `tkey` claim usable in Storage RLS on the first path segment | 2F F-ISO-42 (ISO-HARD c); P4-A1-03 | The service credential with the `storagebroker` prefix check, per-file encryption and F-IT-102 (P4-A1-03 stays partly open) | (rev P5c) Partly (read 2026-12-09); Auth Hooks are Beta (R-70). Spike B6 not run |
| VC-30 | OWASP ASVS 4.0.3 requirement IDs, wording and levels as used in the annex (header note) | 2F-asvs-l2 (all 266 rows), AG-01 to AG-44 | Correct citations and levels only; no architecture depends on the wording | (rev P5c) Confirmed; ASVS 5.0.0 released (remap decision pending) |
| VC-31 | Supabase Auth password hash algorithm and cost factor | 2F-asvs-l2 AG-10 (ASVS 2.4.1, 2.4.4) | Keep the rows Partial; require MFA for every account and passkeys or SSO for privileged roles; record the gap in the ASVS register (design-authority proposal, owner R-B) | (rev P5c) bcrypt confirmed; cost 10 from code only; (gap G5, 2026-12-19) Measured per project: migration 0045 counts hashes by bcrypt cost (Admin Console › Platform Security); met at cost 10 or more |
| VC-32 | Supabase Auth protects TOTP seeds (encryption at rest, no read-back) | AG-14 (ASVS 2.8.2) | Selvara-side TOTP with seeds encrypted under the platform DEK (F-K-31), as AG-14 states | (rev P5c) Not found on the vendor pages; fallback stands (Part C, C5); (gap G5, 2026-12-19) Measured per project: migration 0045 counts verified TOTP secrets by stored shape; met only if all are encrypted, else the AG-14 fallback (owner decision) |
| VC-33 | Vercel serves OCSP stapling on its TLS endpoints | AG-31 (ASVS 9.1.2, 9.1.3, 9.2.4) | Keep the row Partial; the TLS scan in release checks reports it; no design change | (rev P5c) **False** (very likely); fallback applies; R-B acceptance of the fallback not yet recorded |
| VC-34 | Vercel sets a client-IP header that a client cannot forge, and which header that is | AG-44 (ASVS 14.5.4); rate limits and lockout (2E, 2C C-55, C-56); sign-in records (B-RC21) | Rate limits and lockout key on account, session and tenant rather than on IP alone; IP values in sign-in records are labelled "as reported" (design-authority proposal, owner R-B) | (rev P5c) Confirmed (read 2026-12-09): key on `x-real-ip` |

