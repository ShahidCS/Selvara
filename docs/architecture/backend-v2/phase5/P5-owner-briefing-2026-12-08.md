# Owner briefing: the readiness-gate actions deferred by OD-26 (2026-12-08)

| | |
|---|---|
| Status | **DRAFT** for the owner. Nothing here is decided; each section ends with the question to answer. |
| Why now | OD-26 (decisions log) deferred these actions to today. The readiness gate stays **No-Go** until they are settled ([00-readiness-gate.md](00-readiness-gate.md), "shortest remaining path"). |
| Sources | [decisions-log.md](../decisions-log.md) OD-21, OD-24 to OD-26; [assumptions-log.md](../assumptions-log.md) "Vendor facts to verify"; [P3-X3-nfr-registers.md](../phase3/P3-X3-nfr-registers.md) §2.7 and DU-06; [P5-roadmap-calendar.md](P5-roadmap-calendar.md) §5; [P5-reassessment-2026-11-24.md](P5-reassessment-2026-11-24.md) RA2-04. |
| Review | Recommendations are drafts. Budget and vendor choices need management review; the legal items need a qualified compliance or legal reviewer. |

## Summary

| # | Group | What blocks | Recommendation (draft) | Effort for the owner |
|---|---|---|---|---|
| 1 | Budget (OD-21 query) | K-M07(c) stop trigger fires before work starts; V2-R0 cannot be scheduled | Treat USD 5,000 as the **V2-R0 phase budget**, not the programme ceiling; re-plan after V2-R0 with measured effort | Three answers |
| 2 | Vendor facts (27 open) | Gate criterion G3 | Let the design authority verify them from public vendor documentation now; owner confirms the few that need an account or a sales contact | Approve the research; answer about 5 |
| 3 | DU-06 monitoring and email vendors | Needed before V2-R0 (S1 paging) | Shortlist below; pick one of each after the facts are checked | One choice each |
| 4 | Legal A-05, A-10, A-14, A-52, RA2-04 | G3 stays **Not met** while simply deferred | Ask counsel for a scoped review; until then record an explicit DRAFT acceptance with stated limits | Name a reviewer or sign a scoped acceptance |

## 1. Budget (OD-21 query)

Recorded values: full build (V2-R0 to V2-R6), 3 engineer-equivalents at USD 15 an hour, ceiling **USD 5,000**, date **1 January 2027**.

The arithmetic: 3 people × 40 h × USD 15 = USD 1,800 a week, so the ceiling buys about **2.8 weeks**. The estimate is about **USD 81,600** likely engineering and about **USD 135,000** likely to cutover, excluding legal and certification. Stop trigger K-M07(c) ("projected spend over 80% of the ceiling before V2-R3") is therefore already met. The minimum shippable scope (MSS) saves only about 15%.

Options:
- **A (recommended).** USD 5,000 funds V2-R0 only (foundation and measurement). After V2-R0 the mandatory re-plan (K-M05, K-M07) uses the measured effort and you set the next ceiling. K-M07(c) is restated per phase.
- **B.** Raise the programme ceiling to the estimate (about USD 135,000, or about USD 81,600 for engineering alone).
- **C.** Keep USD 5,000 for the whole programme. Not viable for the full build or the MSS; the gate would stay No-Go.

Questions:
1. Which option, A, B or C?
2. Is 1 January 2027 the **start** of V2-R0 (as recorded) or a target date for something else?
3. What rate applies to the external reviewer and pen test (not in the USD 15 engineering rate)?

## 2. Vendor facts (OD-14)

Recorded so far: VC-02, VC-13 (part), VC-14, VC-16, VC-19, VC-21; VC-22 not confirmed. **Still open:** VC-01, VC-03 to VC-12, VC-15, VC-17, VC-18, VC-20, the VC-22 region check, VC-23 to VC-34. Tracking date 31 December 2026.

Every open fact already has a designed fallback, so none can stop the design; a failed fact changes cost or adds work. In gate priority order:

| Priority | Facts | Topic | Fallback if false |
|---|---|---|---|
| 1 | VC-22 (region) | S3 Object Lock compliance mode in region `R1` | Two external timestamp authorities (ADR-013) |
| 2 | VC-23, VC-24 | KMS session tags in key policies; KMS audit log content | Per-tenant grants; a 5-minute log-join job |
| 2 | VC-25, VC-26 | Interim `ks` restore target; Object Lock deletion lag | Self-managed Postgres in the DR region; the 15-minute deletion job |
| 2 | VC-27 to VC-29 | Supabase Auth hard delete; pgaudit nested calls; Storage token claim in RLS | Designed post-assertions and the storage broker |
| 3 | VC-01, VC-03 to VC-06, VC-09, VC-15, VC-17, VC-18, VC-20 | Supabase features: queues and cron, Data API off, Storage, Postgres 16, Auth tiers, pgaudit, pooler limits and lifetime, `pg_stat_statements`, Management API | Listed per row in P3-X3 §2.7 |
| 3 | VC-07, VC-08, VC-10, VC-11 | Stripe countries; Supabase, Vercel and KMS prices; Vercel OIDC and limits; Pakistan MoR or PSP | Configuration, cost model or a one-hop worker |
| 3 | VC-12, VC-30 | ISO/IEC 27001/27005:2022 and OWASP ASVS 4.0.3 wording | Citations only |
| 3 | VC-31 to VC-34 | Supabase Auth hashing and TOTP seed storage; Vercel OCSP stapling and client-IP header | Rows stay Partial, MFA everywhere, IP "as reported" |

Facts that likely need **you** (an account, a quote or sales): VC-08 prices for your plan, VC-11 Pakistan onboarding, VC-13 Vercel Pro and Supabase credits, VC-20 if the Management API docs are not explicit, and VC-25 if it needs a provider quote.

Questions:
4. May the design authority verify the rest from public vendor documentation (web search and the vendors' own docs pages only; no account and no Selvara data sent)? Each result would be recorded in the assumptions log with its source and date.
5. Who answers the account-bound facts above, and by when (the tracking date is 31 December 2026)?

## 3. DU-06: monitoring (observability) and email vendors

Requirement (P3-X3 DU-06, 2F F-DR-08, 2H H-AC-07/08): both in the **EU region**, chosen **before V2-R0** because S1 paging depends on it. The monitoring vendor must also take the KMS and router logs for the tenant-mismatch detector (VC-24).

Draft shortlist, **not yet verified** (to check against the same criteria: EU data residency, DPA and sub-processor list, SSO, paging, log retention and price):
- **Email:** Amazon SES in an EU region (AWS is already the chosen KMS provider under DU-04, so no new processor), or a dedicated transactional provider with an EU region.
- **Monitoring:** a hosted provider with an EU data region that covers logs, metrics, traces and on-call paging in one product, to keep the processor list short.

Questions:
6. Any vendor you already use or must avoid (existing contracts, group policy)?
7. Should the design authority produce a scored comparison of two or three named candidates per category for you to pick from?

## 4. Legal assumptions (OD-24, RA2-04)

| ID | Assumption | Status |
|---|---|---|
| A-05 | The global control plane may hold identity data outside a tenant's region | Owner-accepted; legal pending |
| A-10 | Crypto-shredding is acceptable for erasure in backups (UK GDPR, EU GDPR, UAE PDPL) | Open |
| A-14 | Health customers make Selvara a processor of special-category data | Open |
| A-52 | Selvara is a processor, not a joint controller, including for AI features | Open |
| RA2-04 | The earlier "DRAFT items accepted" record named no firm, qualification, scope, item list, market limits or dates | Open (Medium) |

These are legal positions. They need a qualified reviewer; this briefing does not decide them. G3 cannot be met while they are only deferred.

Options:
- **A (recommended).** Engage counsel for a scoped review of these four assumptions plus DU-20 to DU-27, by market (UK, EU, UAE, Pakistan). Until the opinion arrives, keep the gate No-Go.
- **B.** Record an explicit DRAFT acceptance that answers RA2-04: who accepts (name and role), which items, the markets where sales are allowed meanwhile (for example, no health customers until A-14 is reviewed), and a review-by date. G3 could then be recorded as "accepted as DRAFT with limits".

Questions:
8. A or B? If A, who is the reviewer and what is the target date? If B, who signs, and which market limits apply?

## What happens next

Your answers go into the decisions log as new OD entries, the gate document is updated, and the independent assessment is re-run once G3 can be met. Nothing in this briefing changes code, infrastructure or the gate status.
