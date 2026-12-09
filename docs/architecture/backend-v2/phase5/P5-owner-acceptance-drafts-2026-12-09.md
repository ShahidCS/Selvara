# Phase 5: owner acceptance drafts (2026-12-09)

| | |
|---|---|
| Status | **DRAFT for the owner.** Nothing in this file is decided or signed. Each table has an empty decision column for the owner. |
| Date | 2026-12-09 (rev P5c) |
| Prepared by | Design authority (DA), documentation pass rev P5c |
| Basis | [P5-reassessment-2026-12-09.md](P5-reassessment-2026-12-09.md): RA3-01, RA3-06, RA3-07, RA3-09, RA3-10; RA2-02 and RA2-03. Evidence: [`assumptions-log.md`](../assumptions-log.md) (three vendor passes), [P5-crosscheck-2026-12-09.md](P5-crosscheck-2026-12-09.md), [P5-du06-comparison-2026-12-09.md](P5-du06-comparison-2026-12-09.md), [`decisions-log.md`](../decisions-log.md) (DU table) |
| Privacy | Roles only: R-A (Management Approver), R-B (CISO), R-DEP (deputy approver), technical reviewer, compliance reviewer. No names. A role holder is identified by their own pull request review, not by text in this file. |
| Note | Compliance and legal content is a draft for qualified legal and compliance review. It is not legal advice. |

## How to use this file

1. The owner reads each table and fills the decision column: Yes or No, the date, and the deciding role.
2. The owner records the decisions in their own pull request review (approval with a comment), not by editing someone else's commit. This answers RA2-03 for these records.
3. The DA then copies each decision into `decisions-log.md` as a dated owner decision (OD-33 onwards) and updates the registers.
4. A "Yes" here is not a Go. The independent assessment is re-run after the owner items are done (gate §7, owner steps 1 to 8).

**Common revert rule (applies to every row in section (a)).** If the spike or measurement passes, the item becomes Validated. If it fails, the stated fallback applies without a new owner decision, unless the row says a new decision is needed. If it has not run by the V2-R0 exit gate, the acceptance lapses, the item reverts to Open, and the V2-R0 exit gate fails on it.

## (a) High-impact assumptions: accept the fallback until the spike or measurement passes (RA3-06, G3)

Evidence grades, as used in `assumptions-log.md`: **Read** = the vendor's own page, read on 2026-12-09 (third pass); **D** = vendor documentation sources; **C** = vendor source code; **Local** = local Postgres test; **None** = settled only by measurement. Nothing is **Verified** (no spike has run).

The four legal assumptions (A-05, A-10, A-14, A-52) are already accepted as DRAFT under OD-29 and are not repeated here; their risk is R-68. A-17, A-45 and A-47 are confirmed by vendor documentation but not tested (rev P5c); the first rows below ask the owner to accept them on that basis.

| ID | Assumption (short) | Current status and evidence grade | Fallback if false | Spike or measurement that validates it, and due point | Owner accepts fallback until spike passes (Yes/No, date, role) |
|---|---|---|---|---|---|
| A-17 | Data API can be disabled or expose no schemas | Confirmed by vendor documentation, not tested (VC-03) | F-ISO-15 grants and the daily config probe (already designed) | Config probe on the first project; V2-R0 | |
| A-45 | Vercel OIDC federation to the cloud for both projects | Confirmed by vendor documentation, not tested (VC-10, read 2026-12-09) | None designed: the design forbids long-lived cloud keys (F-D-02, H-NW-04); if federation failed, a new decision would be needed | First deploy to AWS from Vercel; V2-R0 | |
| A-47 | Storage objects are not in database backups | Confirmed by vendor documentation, not tested (VC-04, read 2026-12-09) | The deletion certificate would also state the provider's backup window for objects (2F A-47) | Restore test J-RST; V2-R0 | |
| A-07 | One project holds the launch tenants; a second cell opens past a measured threshold | Open. None (measurement by design). CR-1 provisional (ADR-017) | Lower `T` under CR-1; open the second cell earlier; dedicated cells (R-55) | J-PERF H1 to H13 on the perf cell; owner confirms `T` at the V2-R0 exit (DU-01) | |
| A-11 | Postgres handles the launch schema count | Open. None | As A-07: lower `T`, more cells | J-PERF H3 (catalogue) and H8 (role count); V2-R0 exit | |
| A-15 | A shared cell holds 300 schemas within the NFRs on Large or below | Open. None. VC-17 (no server-connection lifetime setting, Read) already points to a lower `T` | Lower `T`; larger compute | J-PERF H3, H6, H8; V2-R0 exit | |
| A-26 | Per-schema owners, forced RLS, foreign keys to `ref` and `migrator` scale to thousands of roles | Open. None | Lower `T` | J-PERF H3, H5, H8 and J-MIG; V2-R0 exit | |
| A-28 | `ks` holds one key per subject at acceptable cost and latency (DU-28) | Open. None | Size up `ks` compute; batch unwrap and the "unavailable" label (R-21). If still short, key granularity changes through an ADR-003 amendment (**new decision needed**) | J-PERF measurement of `ks` at the V2-R0 exit | |
| A-60 | CI runs the Supabase Postgres image (pgmq, pg_cron, vault) as a service container | Open. None | DA proposal: run the affected database suites against the hosted staging cell (2J J-10.8) and record any divergence from the CI image | First CI run of J-S02 in V2-R0 | |
| A-62 | The J-7.1 tenant and traffic profile is representative | Open. None | Re-measure CR-1 and restate the RTO targets (J-RST-06) | Revisit after the first 20 paying tenants (2J A-62); the V2-R0 value is provisional | |
| A-09 / A-37 | Supabase features exist on the plan: SAML, PITR, Queues, pg_cron, pg_net, file ceiling, Vault | Open (part). Read: SAML on Pro and Team, PITR on all compute sizes, file ceiling 500 GB, Cron **Beta**, Queues **Public Alpha**; Beta and Alpha products are outside the Supabase Enterprise SLA (R-70). Vault not read | ADR-005 decision 7: `ops.job` table path with `FOR UPDATE SKIP LOCKED`; Vercel Cron watchdog or a GitHub scheduled workflow as the tick if pg_cron or pg_net is missing | Depends on the Queues row below; C1 at project creation for the extension list | |
| A-13 | Vercel serverless is enough; jobs run on Supabase scheduling | Open (part). Read: function duration 300 s default, 800 s maximum (VC-10). Cron is Beta | Chunked jobs; long jobs on GitHub runners or the scanning container (ADR-005, R-18) | V2-R0 job-tick spike: one chunked job end to end, watchdog fires on a missed tick | |
| A-16 | Cell Postgres is 16 or later (`INHERIT FALSE, SET TRUE`) | Open. Not found on any page (VC-05); the changelog implies 17 for new projects | VC-05 fallback: on 15 the logins are NOINHERIT; V-002-01 must also prove that a query before `SET ROLE` fails; plan the upgrade before launch | Part C, C1 (`select version();`) at project creation | |
| A-41 | Supabase SAML on the chosen plan, with one provider per tenant in number | Open (part). Read: SAML 2.0 on Pro and above, 50 SSO users included, then USD 0.015 each. The number of SAML providers per project is not stated | ADR-006: Selvara implements the SAML service provider itself | Ask Supabase support (Part E) or add two providers in the V2-R1 identity spike; before the V2-R1 exit | |
| A-46 | Data API exposes no schema; GraphQL off; pgaudit and log drains on the plan | Open (part). D and Read: Data API can be switched off (VC-03); pgaudit at role level; log drains on Pro and above. `misc_set` is not documented by Supabase; GraphQL off not read | VC-03 fallback (empty exposed schema, F-ISO-15 grants, daily config probe); VC-09 fallback (F-ISO-03 post-assertions are the control, OD-32) | Runbook B7: `show pgaudit.log` accepts `misc_set`; config probe in V2-R0 | |
| A-48 | KMS cross-account grants with encryption-context conditions; session tags in key-policy conditions (ISO-HARD) | Partly validated. VC-21 confirmed (owner). VC-23 Read: policy variables are documented in key policies, the PrincipalTag form is not shown. VC-24 Read | VC-23 fallback: per-tenant KMS grants with `EncryptionContextEquals {tkey}`, used only by `keysvc`. VC-24 fallback: a 5-minute join job (or `sourceIdentity`) | Runbook B3 (with the explicit Deny statements, RA3-04) and B4; before the V2-R0 exit | |
| A-63 | The pooler keeps `SET LOCAL` semantics in transaction mode; a role-change log is available | Open. Local test only (VC-28); `misc_set` not documented on Supabase | F-ISO-03 post-assertions stay the control (OD-32); `log_statement` as a secondary signal | Runbook B7 and the J-ISO suite on the Supabase image (J-S02) in V2-R0 | |

**DR vendor facts behind P4-A1-08 (not assumptions, same rule).**

| VC | Fact | Current grade | Fallback if false | Spike, due | Owner accepts fallback until spike passes (Yes/No, date, role) |
|---|---|---|---|---|---|
| VC-22 | S3 Object Lock compliance mode in `R1` | Read (available in eu-central-1, also on existing buckets) | 2F F-K-46 fallback; two external TSAs stay (ADR-013) | Runbook B1 test bucket; V2-R0 exit | |
| VC-25 | Interim `ks` restore target in the cloud account (DR region) | Partly Read; Local test found the ownership defect (RA3-11) | Self-managed Postgres on a virtual machine built by IaC from the `ks` migrations; RTO restated if over 4 h | Runbook B5 with the `ks_owner` pattern and ownership assertions; V2-R0 exit | |
| VC-29 | Storage accepts a per-request token with a `tkey` claim in Storage RLS | Read (no custom-claim example; Auth Hooks are Beta) | `storagebroker` service credential with the prefix check (F-ISO-42); no self-held signing key without an R-B custody decision (RA3-05) | Runbook B6; V2-R0 exit | |
| VC-32 | Supabase protects hosted MFA TOTP secrets at rest (ADR-006 decision 8) | None: the vendor pages say nothing (read 2026-12-09) | AG-14: Selvara verifies TOTP itself with seeds encrypted under the platform DEK (2F F-K-31), which changes ADR-006 decision 1 for TOTP | Runbook C5 at project creation, or a written answer from Supabase support; before V2-R1 (sign-in build) | |

**Queues or the job table for V2-R0 (RA3-06).** One decision; choose one option.

| Option | What it means | For | Against | Owner chooses (Option 1 or 2, date, role) |
|---|---|---|---|---|
| 1. Supabase Queues (pgmq) as the primary job path, `ops.job` kept ready | Build on pgmq as ADR-005 decisions 1 to 4 describe; ADR-005 decision 7 stays the fallback | Less code to write; the design already assumes it | Queues is **Public Alpha**: it may change, has no published limits, and is outside the Supabase Enterprise SLA (R-70). A later switch means migrating live jobs | |
| 2. The `ops.job` table path (ADR-005 decision 7) as the primary for V2-R0 | Plain `ops.job` and `ops.usage_events` tables with `FOR UPDATE SKIP LOCKED`, the same job API, enqueue transactional with the business write. Revisit Queues when it is GA | No Alpha dependency on the job path; plain Postgres, testable on the CI image | More code to own (claiming, retries, dead-letter, fair scheduling); some effort moves into V2-R0 | |

DA recommendation (not a decision): Option 2 for V2-R0, because the job path carries the deletion, export and metering jobs, and an Alpha product outside the SLA should not carry them. The ADR-005 amendment records whichever option the owner chooses.

## (b) DRAFT records for DU-20 to DU-28 (RA3-07, RA3-09)

All nine are "Mandatory for MVP" and Open in the DU table of `decisions-log.md`. DU-06 (vendor choice) is the tenth open mandatory item; it has its own draft (ADR-023 draft and the DU-06 comparison) and is not repeated here. The DA proposes to record DU-20 to DU-27 as **DRAFT working positions with a counsel trigger**, in the same form as OD-29, and DU-28 as **provisional with measurement**. These positions are not legal advice.

| DU | Decision to take (DU table) | Owner (DU table) | DA recommendation: DRAFT working position | Trigger for counsel or measurement | Owner decision (Accept as DRAFT / Other, date, role) |
|---|---|---|---|---|---|
| DU-20 | Confirm that ADR-004 export rotation meets storage limitation | R-A + counsel | Work to the ADR-019 model: exports rotate, the journal is kept with its row, crypto-shredding within the 8-day bound | Counsel review before the first customer contract (OD-29); OD-08 package | |
| DU-21 | Retention schedule G-5 and B-RC01 to B-RC34 | R-A + counsel | Use the DRAFT periods in 2G G-5 and ADR-019 as working values | Counsel review before the first customer contract; final schedule no later than the V2-R4 exit; counsel sign-off on G-5 before the purge job is switched on (P4-A3-05) | |
| DU-22 | Designate a DPO (R-G) or record why not | R-A + counsel | No DPO designated for now; decide (designate, internal or external, or record counsel's reasons why not) before the first health-sector contract | Before the first health-sector customer contract (OD-29 allows the market, so this is a contract-gate check) | |
| DU-23 | UK and EU Art. 27 representatives | R-A + counsel | Appoint representatives where Selvara has no establishment, before contracting with UK or EU customers | Before the first UK or EU customer contract. Live now under OD-29 ("no market limit") | |
| DU-24 | DPA outline and subprocessor list for counsel drafting | R-A | Approve the outline; draft the subprocessor list from DU-04 (AWS, decided), DU-06 (once chosen), Supabase, Vercel, and the AI and payment providers in use (A-04) | DU-06 vendor choice; counsel drafting before the first customer contract | |
| DU-25 | Legal confirmation of the paraphrase position | R-A (legal) | Work to OD-09: framework ids, titles and paraphrases only | Counsel review before the first customer contract | |
| DU-26 | Legal confirmation of pseudonymous audit ids | R-B (legal) | Work to OD-10: pseudonymous ids in logs (A-53) | Counsel review before the first customer contract | |
| DU-27 | Other OD-08 legal reviews: UAE executive regulations and health localisation, Pakistan bill, staff access from Pakistan (R-48) | R-A | Single region `R1`; staff access under the R-48 treatment (SCCs and UK Addendum) | Counsel review before the first customer contract; the UAE health part before the first UAE health-sector contract | |
| DU-28 | Sizing of `ks` for per-subject keys (tens of thousands per tenant) | R-B | Provisional: per-subject keys as designed (A-28), `ks` at the compute size in 2H | J-PERF measurement at the V2-R0 exit; fallback as A-28 in section (a) | |

The counsel trigger becomes a release-gate and contract-gate check: "counsel's opinion on file before the first customer contract" (2K check drafted in the parallel rev P5c pass; risk R-68).

## (c) Role-holder appointment records (RA3-10, P4-A3-18, P4-A3-19)

These records replace the dependence of `docs/security/SOD_MATRIX.md` §16 on the void sign-off table. Placeholders are in angle brackets. SOD_MATRIX is a protected file: the owner approves any change that points to these records.

### Technical reviewer (OD-12, 2K K-M06)

| Field | Entry |
|---|---|
| Role | Contracted technical reviewer. Reviews code, migrations and isolation-critical SQL at every release gate, and signs the technical part of the gate. Not an approver of platform four-eyes actions (SOD_MATRIX §16) |
| Scope | Design conformance; router, keys and authorisation code; migrations; test plans; the monthly independent review under ADR-021 when R-D does not do it |
| Out of scope | Platform four-eyes approvals; changes they wrote themselves |
| Start date | `<date>` |
| Term and renewal | `<term>`; reviewed at every release gate |
| Rate | `<USD per hour>` (OD-27: still to be quoted. `P5-effort-estimate.md` §6 records USD 15 an hour for engineers, to confirm for the reviewer) |
| Expected hours | About 142 hours for V2-R0 (reassessment RA3-01); later releases per effort §2.3 |
| Review service level | `<n>` working days per release-gate review; `<n>` working days per pull request marked isolation-critical |
| Independence statement | "I did not write the code I review, I am not an approver of the changes I review, and I have no interest that conflicts with an independent review. I will declare any conflict before a review." |
| Confidentiality | Synthetic data only in the repository; no access to production customer data through this role |
| How the holder confirms | The holder approves the pull request that adds this record, from their own account, with the comment: "Technical reviewer appointment accepted on these terms." |
| Owner approval (R-A, date) | |

### Deputy approver R-DEP (OD-18, ADR-021, SOD_MATRIX §16)

| Field | Entry |
|---|---|
| Role | Deputy approver. Acts for R-A **or** R-B, never both in one action, in platform four-eyes actions, dual-role kinds, deletion approvals (D-58), key-store restore, release of a keep-newest hold, and break-glass |
| Scope | As the SOD_MATRIX §16 delegation record |
| Out of scope | Tenant workspace access (only through a customer support grant); changing their own roles; approving their own requests |
| Start date | 2026-11-24 (recorded in SOD_MATRIX §16); confirm `<date>` |
| Term and renewal | Until written revocation, or until a second person holds R-A or R-B; reviewed at every release gate |
| Retainer | `<USD per month>` (`P5-effort-estimate.md` §6: "Not given") |
| On-call terms | S1 acknowledgement within 15 minutes, 24/7 (OQ-22), from the first external tenant; quarterly paging and `ks` restore drills (2H H-KS-12) |
| Independence statement | "I will not approve a request I made, I will not act for both R-A and R-B in one action, and I will declare any conflict before acting." |
| How the holder confirms | The holder approves the pull request that adds this record, from their own account, with the comment: "R-DEP appointment accepted on these terms." |
| Owner approval (R-A, date) | |

## (d) Sign-off withdrawal note (RA2-02, RA2-03)

Proposed note for the gate §3 sign-off table. The owner approves it in their own review; the DA then adds it above the table without deleting the rows.

> **Withdrawn (owner, `<date>`).** The rows dated 24-11-2026 were signed before the independent assessment recommended Go (RA2-02), and no signatory has confirmed in their own review (RA2-03). They are withdrawn and have no effect. After a Go recommendation, each role holder signs their own row in their own pull request review, naming the conditions and residual items they accept by ID. The compliance row will refer to OD-29: the legal assumptions are accepted as DRAFT by the owner as product owner, with no legal qualification claimed; a compliance reviewer signs only for a review they have actually carried out.

| Row (by role) | Current state | After withdrawal | Re-sign when | Owner approves withdrawal (Yes/No, date, role) |
|---|---|---|---|---|
| Technical approver (contracted reviewer) | Signed 24-11-2026, before Go | Withdrawn | After a Go, and after the appointment record in (c) is confirmed | |
| Security approver (R-B) | Signed 24-11-2026, before Go | Withdrawn | After a Go | |
| Management approver (R-A) | Signed 24-11-2026, before Go | Withdrawn | After a Go | |
| Compliance and legal reviewer | Signed 24-11-2026, "DRAFT items accepted"; conflicts with OD-29 (RA3-09) | Withdrawn; text to be reconciled with OD-29 | After a Go, for the review actually carried out | |
| Deputy approver (R-DEP) | Signed 24-11-2026, before Go | Withdrawn | After a Go, and after the appointment record in (c) is confirmed | |

## (e) V2-R0 budget decision (RA3-01, P4-A3-17, R-69)

**Facts, from the reassessment (RA3-01) only:**
- OD-27 makes USD 5,000 the V2-R0 phase budget.
- V2-R0 is estimated at 22 / 35.5 / 58 person-weeks (low / likely / high). At the recorded USD 600 a person-week that is USD 13,200 / 21,300 / 34,800.
- On top: about 142 reviewer hours and about USD 850 a month of infrastructure.
- USD 5,000 buys about 8 person-weeks, which is 38% of the low estimate.
- The roadmap's V2-R0 window (1 January to 16 April 2027, 3 engineer-equivalents) is about 45 person-weeks.
- The reassessment puts a V2-R0 ceiling that covers the estimate, with reviewer and infrastructure, at about USD 25,000.

| Option | What the owner records | Effect | Owner chooses (A or B, figures, date, role) |
|---|---|---|---|
| A. Raise the V2-R0 budget | A V2-R0 ceiling at or above the V2-R0 estimate (the reassessment's figure is about USD 25,000 with reviewer and infrastructure) | The V2-R0 scope and the roadmap window stand. The spend is higher than the current ceiling | |
| B. Cut V2-R0 to fit USD 5,000 | Which V2-R0 items are kept, the reduced staffing, and the new V2-R0 end date | The ceiling stands. Less of V2-R0 is built within it (about 8 person-weeks); the V2-R0 exit and later dates move. The V2-R0 exit criteria are restated for the reduced scope | |

In either case: record the technical reviewer and pen-test rate (OD-27: still to be quoted). The DA restates K-M07(c) per phase and updates effort §6 and roadmap §5 (parallel rev P5c pass).

## (f) Risk entries for owner acceptance (rev P5c)

| Risk | Short | Proposed owner | Owner accepts the entry and its treatment (Yes/No, date, role) |
|---|---|---|---|
| R-68 | Legal assumptions accepted as DRAFT without counsel (OD-29); counsel review before the first customer contract; gate check at V2-R6 and before the first sale | R-A | |
| R-69 | V2-R0 budget below the V2-R0 estimate (RA3-01) | R-A | |
| R-70 | Beta and Alpha vendor features outside the Supabase Enterprise SLA (Cron, Queues, Auth Hooks) | R-B | |

Full text: [`risks.md`](../risks.md).
