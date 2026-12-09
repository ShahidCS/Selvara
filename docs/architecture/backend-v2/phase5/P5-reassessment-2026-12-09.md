# Phase 5 re-assessment: Selvara back-end v2 (after the owner decisions OD-25 to OD-32 and the vendor-fact passes of 2026-12-08)

| | |
|---|---|
| Date | 2026-12-09 |
| Assessor | Independent readiness assessor (AI agent; did not write the design, the fixes or the decision records). Read-only on the repository. |
| Inputs | Repository at HEAD `d2f688d` (main). `phase5/00-readiness-gate.md` (all sections, including the updates of 2026-12-08); `phase5/P5-readiness-evidence.md`; `phase5/P5-reassessment-2026-11-24.md`; `phase5/P5-owner-briefing-2026-12-08.md`; `phase5/P5-open-items-runbook-2026-12-08.md`; `phase5/P5-effort-estimate.md`; `phase5/P5-roadmap-calendar.md`; `decisions-log.md` (DU-01 to DU-38, OD-12 to OD-32); `assumptions-log.md` (A-01 to A-64, VC tables, "Results recorded 2026-11-24", "Results recorded 2026-12-08", "Second pass recorded 2026-12-08"); `risks.md`; `open-questions.md`; `phase4/00-phase4-summary.md` (Findings Register); `adr/` ADR-001 to ADR-021; `phase2/` 2B, 2D, 2F, 2G, 2H, 2J, 2K (specific rows); `docs/security/SOD_MATRIX.md` §16; `front-end/vercel.json`; git history of the gate file and of PR #272 and #270 (review records via the GitHub REST API). The clone is shallow (history from 2026-12-04). |
| Privacy | People are referred to by role only. |
| Note | Compliance content is a draft pending qualified legal and compliance review. |

## 0. Verdict

| Gate | Criterion | Verdict | One-line reason |
|---|---|---|---|
| G1 | No open Critical or High findings | **Not met** | The Critical P4-A1-07 and RA2-01 are closed, but five Highs stay open (P4-A1-08, P4-A3-17, P4-A3-18, RA2-02, RA2-03) and one new High is raised (RA3-01: the V2-R0 budget is below the V2-R0 estimate). |
| G2 | All mandatory MVP decisions made and recorded as ADRs | **Not met** | DU-06 vendor choice open; DU-20 to DU-27 (legal, mandatory) still Open; DU-28 open; DU-04 decided but without the ADR the log promises; OD-31 and OD-32 change ADR-002, ADR-003 and ADR-019 territory but no ADR was updated. |
| G3 | High-impact assumptions validated or explicitly accepted | **Not met** (legal part: met with conditions) | 18 high-impact assumptions are still "Open" in the register; the vendor results are working findings from search extracts and source, no spike has run, and the owner has not accepted the fallbacks. The four legal assumptions are explicitly accepted as DRAFT (OD-29). |
| G4 | No Missing coverage cells for MVP modules | **Met** | Unchanged since 2026-11-24; no change to the coverage material in the visible history. Not re-derived cell by cell. |
| G5 | Provisioning, isolation testing, migration and single-tenant restore designed with test plans | **Met with conditions** | Designs and test IDs stand. The 2026-12-08 decisions add tests that are not yet in 2J (OD-31 bucket-versioning release check, OD-32 wrapper test, `ks` ownership assertions); provisioning tests remain thin. |
| G6 | Sign-off table prepared (valid signatures only after Go) | **Not met** | Prepared, but unchanged since the 24-11-2026 signatures given against a No-Go; no signatory has confirmed in their own review (RA2-02, RA2-03 open). |

**Overall recommendation: No-Go.**

The design is materially closer to Go than on 2026-11-24. The Critical items are closed, every vendor fact has a working result and a fallback, and the legal assumptions have an explicit DRAFT acceptance. What remains is mostly record-keeping and owner acceptances, with one substantive issue: the V2-R0 budget (RA3-01). No conditional Go is supportable while High findings are open and G2 and G3 are unmet.

## 1. What changed since 2026-11-24

Repository changes to the back-end v2 design in the visible history: one PR (#272, merged 2026-12-08, **no reviews recorded**) added OD-27 to OD-32, the vendor-fact results of 2026-12-08 (first and second pass), the owner briefing, the open-items runbook and two lines in the gate. A separate PR (#270, no reviews recorded) pinned `regions: ["fra1"]` in `front-end/vercel.json` (a protected file; the assumptions log records owner approval). Other commits touched only inventory notes and one line of 2E.

| Area | Change | Assessor's reading |
|---|---|---|
| Budget (OD-27) | USD 5,000 restated as the V2-R0 phase budget, start 1 Jan 2027; re-plan after V2-R0; reviewer and pen-test rate still to be quoted | Clarifies the query but does not fund V2-R0 (RA3-01). `P5-effort-estimate.md` §6 and `P5-roadmap-calendar.md` §5 still carry the old "owner query open" text, although OD-27 says they are to be restated. |
| DU-06 (OD-28) | Region decided: Frankfurt. Vendor choice still open | Partial. Mandatory and needed before V2-R0 (S1 paging). |
| Legal (OD-29) | A-05, A-10, A-14, A-52 accepted as DRAFT by the owner as product owner; no market limit; counsel before the first sale; revert to Open otherwise | Explicit acceptance in form. Answers RA2-04. Conditions in RA3-09. |
| Vendor facts (OD-30) | Every remaining VC has a working result from public documentation, documentation sources and code; VC-28 and VC-33 false; spikes VC-22, 23, 24, 25, 29 outstanding | Not "validated" under the project's own grading (see G3). |
| Second pass (desk review) | VC-04 versioning, VC-07 Stripe list, VC-08 PITR on all sizes, SES Global Shared Delivery, VC-28 local test, B5 ownership defect, B3 KMS Deny, B6 signing-key custody, Vercel function region | Handled in the runbook and the logs; **not** carried into the ADRs or phase 2 design of record (RA3-02 to RA3-05). The text itself says: "No spike has been Verified, so the readiness gate does not move on this pass." |
| OD-31 | Supabase Storage object versioning stays disabled; release check | Sound decision; not in 2G, ADR-019 or 2J. |
| OD-32 | Tenant-context logging fixes for VC-28 | Sound intent; contradicts ADR-002 and F-ISO-03 in three places (RA3-03). |
| Vercel region | `fra1` pinned in `front-end/vercel.json` | Handled. |
| Sign-off table | **Unchanged** since 24-11-2026 | RA2-02 and RA2-03 unchanged. |

## 2. Status of earlier findings

### 2.1 Re-assessment findings of 2026-11-24

| ID | Sev | Status now | Evidence |
|---|---|---|---|
| RA2-01 R-A and R-B held by one person | Critical | **Closed** | ADR-021 Accepted (OD-18); R-66 accepted; SOD_MATRIX §16 delegation record; A-08 superseded by A-08b. Residual: see RA3-10 (the role holders are identified only in the sign-off table). |
| RA2-02 Signed before Go | High | **Open** | Gate §3 unchanged (git history: the table is untouched by #272); gate §1 and §6 still say No-Go. This assessment does not recommend Go, so the signatures remain without effect. |
| RA2-03 Signature provenance | High | **Open** | No signatory has confirmed in a PR review or own commit; PR #272, which changed the gate, has zero reviews. |
| RA2-04 Compliance acceptance not specific | Medium | **Closed by OD-29**, with conditions | OD-29 names the accepting role, the items, the market position ("no market limit") and a trigger date (before the first sale). It disclaims legal qualification, which is honest but leaves the sign-off table's compliance row ("DRAFT items accepted") inconsistent (RA3-09). |
| RA2-05 H-DR-H / H-DR-DEP | Low | **Closed** | decisions-log uses H-DR-H. |
| RA2-06 D-58 "R-D" | Low | **Closed** | 2D D-58 says R-DEP. |

### 2.2 Phase 4 Critical and High findings, and RA-01

| ID | Sev | Register status (as written) | Status now (assessor) | Evidence |
|---|---|---|---|---|
| P4-A1-07 Key-store loss | Critical | "Open-owner action ... owner ratifies H-DR-H and DU-02" | **Closed** (register stale) | OD-20 ratified H-DR-H and decided DU-02; 2H H-DR-E/G/H show Decided/Closed/Ratified. R-41 stays open until the first drill (test, not a gate item). |
| RA-01 KS-SNAP keep-newest | High | "Closed in design; owner ratifies with H-DR-H" | **Closed** | Ratified with H-DR-H (OD-20). |
| P4-A1-01 No per-tenant credential | High | Closed by owner acceptance | **Closed**, but the acceptance rests on ISO-HARD, and ISO-HARD (a) has a policy gap (RA3-04) | OD-15; F-ISO-40. |
| P4-A1-08 DR on unverified vendor facts | High | Partly closed; remaining VC facts open | **Open** (closable by owner acceptance) | DR-critical facts VC-02, 14, 16, 19 recorded on 2026-11-24. VC-25 (interim `ks` restore target) is a spike not run. Fallbacks exist (H-9.4) but no owner acceptance of "fallback applies until the spike passes" is recorded. |
| P4-A2-01 ASVS chapter level | High | Closed | **Closed** | 2F-asvs-l2. VC-30: ASVS 5.0.0 released; remap decision pending (not a gate item). |
| P4-A3-01 `auth` schema | High | Closed | **Closed** | D-80a. VC-27 follow-up (purge by payload user id, entry written by the delete itself) is not yet in D-80a (RA3-02). |
| P4-A3-08 Final export | High | Closed | **Closed** | Unchanged. |
| P4-A3-12 ISO gaps | High | Closed (OD-22) | **Closed** | Roadmap §4. |
| P4-A3-14 SLA | High | Closed (OD-23) | **Closed** | ADR-020 amended; VC-13 rest confirmed. |
| P4-A3-17 MVP feasibility | High | Open-owner action | **Open**, and not closable as OD-27 suggests | See RA3-01. |
| P4-A3-18 No technical approver | High | Open-owner action | **Open** | SOD_MATRIX §16 defines the role but names the holder only by reference to the sign-off table; no engagement terms, review SLA or rate recorded (OD-27: "still to be quoted"); `P5-effort-estimate.md` §6 says the USD 15 rate needs confirmation for the reviewer. The gate §6 target date for terms is 31 Dec 2026. |
| P4-A3-19 Two-person load / deputy | High (re-rated) | "appointment pending" | **Closed in substance** (register stale), with RA3-10 | SOD_MATRIX §16 delegation (start 2026-11-24); retainer "Not given" (effort §6). |

**G1 count: open High = P4-A1-08, P4-A3-17, P4-A3-18, RA2-02, RA2-03, plus new RA3-01. Open Critical = none.**

## 3. Gate criteria in detail

### G1. Not met. See section 2 and RA3-01.

The 2026-12-08 desk-review items were checked for new Highs:

| Item | Handled where | Rated |
|---|---|---|
| B5 `ks` ownership defect (PG 16+ `alter owner` needs `SET ROLE` to the new owner) | Runbook B5 corrected; assumptions log says "the `ks` migrations must follow the same pattern". Tenant schemas already use `SET ROLE t_owner` (2B B-M13) and an ownership drift check (B-M33); `ks` has no equivalent in 2F F-ISO-41, 2H or ADR-009 | Low (RA3-11) |
| KMS key policy needs explicit Deny | Runbook B3 only. ADR-003 decision 9 and 2F F-ISO-40 still claim the Allow conditions alone bind tenants | Medium (RA3-04) |
| B6 signing-key custody | Runbook B6 only. 2F F-ISO-42 still says `storagebroker` switches to a per-request token "where Supabase Storage accepts" one, without saying how it is minted | Medium (RA3-05) |
| SES Global Shared Delivery | Assumptions log: "if SES is chosen, set REGIONAL". DU-06 vendor not chosen | Low (RA3-12) |
| Vercel function region | `regions: ["fra1"]` pinned (PR #270) | Handled; the F7 row still says "no `regions` pin" (stale wording, RA3-08) |

None of these is High on its own, because each has a designed fallback or sits inside an accepted residual. Together they show that the decisions of 2026-12-08 live in the logs and the runbook, not in the design of record (RA3-02).

### G2. Not met.

- **DU-06** (observability and email vendors): region decided (OD-28), vendor open. Mandatory and needed before V2-R0 (S1 paging, and the KMS log join of F-ISO-43 depends on it).
- **DU-20 to DU-27** (legal): all "Mandatory for MVP: Yes" and still "Open" in `decisions-log.md`. The gate's OD-25 update lists them as open; the gate's 2026-12-08 update says "the open mandatory item is the DU-06 vendor choice". That is a contradiction (RA3-07). OD-29 accepted four *assumptions*, not these *decisions*. DU-23 (Art. 27 representatives, "Yes, if selling to the UK or EU") and DU-22 (DPO before the first health tenant) become live at once under OD-29's "no market limit".
- **DU-28** (`ks` sizing): Open, "J-PERF measurement", with no provisional value. DU-01 is acceptable as made (CR-1 provisional, ADR-017 Accepted, `T` confirmed at the V2-R0 exit).
- **DU-04** (AWS) closed by OD-25, but the decisions log says "DU-04 (cloud provider) and DU-06 (observability and email) get their own ADRs when the owner takes them". There is no DU-04 ADR.
- **ADRs not updated for OD-27 to OD-32.** `grep` finds OD-27 to OD-32 only in `decisions-log.md`, `assumptions-log.md`, the gate and the runbook. ADR-002 decision 8 still relies on pgaudit `FUNCTION` logging nested `set_config` ("verify nested calls are logged, VC-09"), which VC-28 shows to be false. ADR-003 decision 9 has no Deny. ADR-019 and 2G have no Storage-versioning line (OD-31 says "one policy line in the retention design (2G)"). ADR-006 still says the Supabase SAML, MFA and WebAuthn facts are "all to verify". ADR-005 does not record that Queues is Public Alpha.

### G3. Not met (legal part met with conditions).

**Is a "working result from public documentation" validated?** Not by the project's own standard:
- The assumptions log defines **Validated** as "confirmed by the owner or a source"; the 2026-12-08 table itself says "Results are working findings, not a vendor confirmation"; the runbook says a page read is "Confirmed (read on date)" and only a test is "Verified"; the second pass says "the readiness gate does not move on this pass".
- Results graded **D** (vendor documentation sources) or **C** (vendor source code) are a reasonable "source" for documentary facts (for example VC-03, VC-04, VC-09, VC-15, VC-18, VC-20). Results graded **S** (search-engine extracts) or **3P** are not; they need the vendor page re-read (runbook Part A).
- Spikes (VC-22 Object Lock in `R1`, VC-23, VC-24, VC-25, VC-29) cannot be validated from documentation at all. Each has a designed fallback, so G3 can be met for them by **explicit owner acceptance** of "fallback applies until the spike passes, spike due before the V2-R0 exit". No such acceptance is recorded.
- The register still shows 18 high-impact assumptions as **Open**: A-07, A-09, A-11, A-13, A-15, A-16, A-17, A-26, A-28, A-37, A-41, A-45, A-46, A-47, A-48 (partly), A-60, A-62, A-63. None was updated after OD-30 or the second pass, even where the result supports it (A-17 and A-46 by VC-03 and VC-09; A-47 by VC-04; A-45 by VC-10). The block "High-impact assumptions not yet validated" still lists A-20, A-23 and A-51, which are Validated.
- Capacity assumptions (A-07, A-11, A-15, A-26, A-28, A-60, A-62) are by design settled by measurement at V2-R0. That is acceptable only if the owner explicitly accepts them as provisional with CR-1 and the measurement gate. Not recorded.
- A-09 / A-37: Queues is Public Alpha. Someone must decide whether V2-R0 builds on Queues or on the ADR-005 decision 7 table path.

**The false facts.** VC-28 has an accepted fallback (OD-32: post-assertions remain the control), but OD-32 needs correcting (RA3-03). VC-33 (OCSP stapling) has a recorded fallback (ASVS row stays Partial); it is not high impact, but the fallback is a "design-authority proposal, owner R-B" with no recorded R-B acceptance. Low.

**Legal assumptions (A-05, A-10, A-14, A-52) under OD-29.** "Accepted as DRAFT by the owner as product owner" meets "explicitly accepted" in form: an accountable role, named items, a stated market position and a trigger date, with no claim of legal qualification. It closes RA2-04. Conditions (RA3-09): there is no risk-register entry for selling in every market, including health, before counsel; the trigger "before the first sale" is not a release-gate check in 2K; and the sign-off table's compliance row still records a reviewer accepting the DRAFT items, which OD-29 now contradicts.

### G4. Met.

Unchanged. The coverage material was not edited in the visible history. This assessment did not re-derive the matrix.

### G5. Met with conditions.

The designs and test IDs for provisioning, isolation, migration and single-tenant restore stand (2J, ADR-004 V-004-17 to 19, J-KSS, F-IT). Conditions:
- Add the OD-31 release check (bucket versioning `DISABLED`) and the OD-32 wrapper test to 2J.
- Add ownership assertions for `ks` to the `ks` migration and provisioning tests (RA3-11).
- Add J-ISO cases with a deliberately broad IAM policy (RA3-04).
- The provisioning test group is still thin (no J-PRV group), as noted on 2026-11-24.

### G6. Not met.

The table is prepared but unchanged since 24-11-2026. The signatures were given against a No-Go and remain without effect. No signatory has confirmed in their own review. SOD_MATRIX §16 relies on the same table for the identities of the role holders, including R-DEP and the technical reviewer (RA3-10).

## 4. New findings

| ID | Finding | Severity | Evidence | Fix | Owner |
|---|---|---|---|---|---|
| RA3-01 | **The V2-R0 phase budget is below the V2-R0 estimate.** OD-27 makes USD 5,000 the V2-R0 budget. V2-R0 is estimated at 22 / 35.5 / 58 person-weeks: USD 13,200 / 21,300 / 34,800 at the recorded USD 600 a person-week, plus about 142 reviewer hours and about USD 850 a month of infrastructure. USD 5,000 buys about 8 person-weeks, which is 38% of the *low* estimate. The roadmap's V2-R0 window (1 Jan to 16 Apr 2027, 3 engineer-equivalents) is about 45 person-weeks. K-M07(c) is written against a programme ceiling ("before V2-R3") and has not been restated per phase. OD-27's statement that "P4-A3-17 can close once the rate is recorded" does not hold. | **High** | decisions-log OD-27; `P5-effort-estimate.md` §2.1, §2.3, §6; `P5-roadmap-calendar.md` §5; 2K K-M07 | Owner: set a V2-R0 ceiling at or above the V2-R0 estimate (likely about USD 25,000 with reviewer and infrastructure), or cut V2-R0 scope or staffing to fit USD 5,000 and accept the date effect. Record the reviewer and pen-test rate. DA: restate K-M07(c) per phase, and update effort §6 and roadmap §5 to OD-27. | Owner (DA for the text) |
| RA3-02 | **The design of record does not carry the 2026-12-08 decisions and results.** ADR-002 decision 8 and 2F F-ISO-06 / F-AB-02 rely on pgaudit `FUNCTION` for nested `set_config` (VC-28 false). ADR-003 decision 9 and F-ISO-40 have no Deny. OD-31 is absent from 2G, ADR-019 and 2J. ADR-006 says the SAML, MFA and WebAuthn facts are "all to verify". ADR-005 omits Queues Public Alpha. D-80a lacks the VC-27 payload-match rule. Effort §6 and roadmap §5 are not restated (OD-27). | Medium (blocks G2) | `grep OD-2[7-9]\|OD-3[0-2]` hits only the logs, gate and runbook; ADR-002 l.36; ADR-003 l.45; ADR-006 l.14; 2D D-80a | Amend ADR-002, ADR-003, ADR-005, ADR-006 and ADR-019 (revision notes, owner re-acceptance where a decision changed), 2F, 2G, 2D and 2J. | DA, then Owner to re-accept the amended ADRs |
| RA3-03 | **OD-32 contradicts the routing design.** (a) Its pgaudit class list `function, role, ddl, write` omits `MISC` / `MISC_SET`, which is where pgaudit logs `SET ROLE`. ADR-002 decision 8 and DU-09 alert on role statements through `MISC`, so detection of an injected `SET ROLE` would be lost. (b) "No tenant key in statement text" cannot hold: role and schema identifiers carry the key (`SET LOCAL ROLE t_<tkey>_rw`, `search_path = t_<tkey>`; F-ISO-03, DA-02). (c) The wrapper sets `app.tkey`, while the cell preamble sets `app.tenant_id`; `app.current_tenant()` is defined nowhere in the design. (d) `write` on the login roles logs every DML statement: volume and cost are not considered. | Medium | decisions-log OD-32; ADR-002 decisions 4 and 8; 2F F-ISO-03, F-ISO-41 | Restate OD-32: keep `MISC_SET` (or `MISC`) with `ROLE` and `FUNCTION`; limit (3) to "no tenant key as a literal *value* outside identifiers"; name the settings each wrapper covers; size the log volume. Record the result in ADR-002 and test it in B7 and 2J. | DA, R-B to accept |
| RA3-04 | **ISO-HARD (a) as written can be bypassed by IAM.** The key policy in F-ISO-40 uses Allow conditions only. While the default root statement delegates to IAM, any over-broad identity policy grants KMS use outside the tag and context binding. ISO-HARD is part of the basis of the owner's OD-15 re-acceptance of R-02 (impact Critical). The question of who may set the `tkey` session tag (role chaining from Vercel OIDC, one-hour limit) is also open and is the real trust boundary. | Medium | 2F F-ISO-40, F-T-070, F-T-075; ADR-003 decision 9; runbook B3 | Add explicit Deny statements (context ≠ tag; untagged session), or remove IAM delegation on `kek/*`. Add J-ISO tests with a broad IAM policy. Record the tag-setting boundary in the F-T-075 residual and in the OD-15 context. | DA, R-B |
| RA3-05 | **Storage per-request token path has no key-custody rule.** F-ISO-42 says `storagebroker` switches to a per-request token with a `tkey` claim where Storage accepts one. Minting such tokens needs a signing key; an imported or self-held key can mint any role, including `service_role`, for every tenant. | Medium | 2F F-ISO-42; runbook B6; assumptions log VC-29 | State in F-ISO-42 that only the Custom Access Token Hook path (no held key) may be used without a recorded R-B custody decision (key in KMS, four-eyes on use or rotation). Until then the service credential with the prefix check stays. | DA, R-B |
| RA3-06 | **High-impact assumptions are neither validated nor explicitly accepted (G3).** 18 HI assumptions are "Open"; vendor results graded S or 3P are not confirmations; spikes have not run; no owner acceptance of the fallbacks. Queues (Public Alpha) as the primary job path is undecided. | Medium (blocks G3) | assumptions-log HI rows and the "not yet validated" block; "Results recorded 2026-12-08" method note; second pass ("gate does not move") | Either run runbook Parts A to C (re-read S items, spikes B1 and B3 to B6, project-creation facts), or record an owner acceptance per HI assumption: fallback, spike or measurement due before the V2-R0 exit, revert rule. Decide Queues or the `ops.job` path for V2-R0. DA updates the statuses. | Owner (DA drafts the acceptance table and updates statuses) |
| RA3-07 | **Open mandatory decisions are under-counted, and DU-04 has no ADR (G2).** The gate's 2026-12-08 line lists only DU-06. DU-20 to DU-27 and DU-28 are Open and mandatory. DU-04 lacks the ADR the decisions log promises. | Medium (blocks G2) | gate §6 updates (OD-25 vs OD-27 to OD-30); decisions-log DU table and the note below the ADR index | Owner: choose the DU-06 vendors (runbook Part D) and record them in a new ADR with the residency settings. Record DU-20 to DU-27 as DRAFT positions with "counsel before the first sale" (as OD-29), with DU-22 and DU-23 tied to the first health and first UK or EU contract. Record DU-28 as provisional with measurement at the V2-R0 exit. DA: write the DU-04 ADR, or amend ADR-005 and 2H H-AC. | Owner, DA |
| RA3-08 | **Stale and contradictory statuses across the registers.** Findings Register P4-A1-07 ("owner ratifies H-DR-H and DU-02") and P4-A3-19 ("appointment pending") contradict OD-20 and OD-18. decisions-log "Owner decisions pending at the Phase 5 gate" still lists decided items. DU-18 and DU-19 say "ADR-016 / ADR-015 (Proposed)" although both are Accepted. DU-36 and OQ-17 say "ratification pending". OQ-12 says "A-08 validated" although A-08 is superseded. The HI list includes Validated A-20, A-23 and A-51. R-03 says "owner appointment pending". R-06 is still "VC-01 to VC-22 before Phase 5". The VC-23 to VC-34 "Result (owner)" column is empty while the results sit in another table. F7 says `vercel.json` has no `regions` pin. Gate §6 says "two owner asks remain" after VC-07 closed. The gate §1 status line was not updated. | Medium | the files named | One consistency pass; add a "last updated" stamp to each register. | DA |
| RA3-09 | **OD-29 is explicit but has open conditions.** There is no risk entry for selling in every market, health included, before counsel. "Before the first sale" is not a release-gate or contract-gate check. DU-22 and DU-23 become live immediately. The sign-off table's compliance row ("DRAFT items accepted" by a reviewer) conflicts with OD-29 (owner acceptance, no legal qualification claimed). | Medium | decisions-log OD-29; risks.md (no entry); 2K K-M04 to K-M08; gate §3 compliance row | Add a risk (for example R-68) owned by R-A. Add a 2K check "counsel's opinion on file before the first customer contract". Reconcile or withdraw the compliance row's text. | Owner (DA drafts the risk and the 2K check) |
| RA3-10 | **Role-holder records depend on an invalid table.** SOD_MATRIX §16 identifies the holders of R-A/R-B, R-DEP and the technical reviewer only by reference to the sign-off table, whose signatures are without effect (RA2-02, RA2-03). The R-DEP retainer is "Not given". The technical reviewer has no engagement terms, review SLA or rate. This keeps P4-A3-18 open and makes the P4-A3-19 closure conditional. | Medium | SOD_MATRIX §16 first paragraph and "Technical reviewer" row; P5-effort-estimate §6; OD-27 | Record the appointments (role, start date, scope, independence, SLA, rate or retainer) in a dated owner decision or in SOD_MATRIX itself (protected; owner approves), independent of the gate sign-off. | Owner (DA drafts) |
| RA3-11 | **`ks` ownership pattern not in the design.** The B5 defect shows that a script can pass while objects stay owned by the admin user. Tenant schemas are covered (B-M13 `SET ROLE t_owner`, B-M33 ownership drift); `ks` is not. | Low | assumptions-log VC-25 second pass; 2F F-ISO-41; 2B B-M13, B-M33 | State in F-ISO-41 or 2H that `ks` migrations run as `ks_owner` and assert `proowner` and `tableowner`. Add the check to the `ks` drift report and to J-KSS. | DA |
| RA3-12 | **DU-06 residency settings must travel with the vendor choice.** If SES is chosen, Global Shared Delivery must be set to `REGIONAL` and checked in release checks; the equivalent applies to the monitoring vendor. The note is only in the assumptions log. | Low | assumptions-log DU-06 rows; runbook Part D | Carry it into the DU-06 ADR and into 2H release checks. | DA (with the DU-06 decision) |

## 5. Shortest path to Go

Ordered. Most items can run in parallel; the re-assessment comes last.

**Design authority (documentation; one pass):**
1. Consistency pass over the registers, the Findings Register and the gate §1 (RA3-08). Close P4-A1-07 and RA-01 in the register against OD-20.
2. Carry OD-27 to OD-32 and the 2026-12-08 results into the design of record: ADR-002 (RA3-03 corrections), ADR-003 and F-ISO-40 (Deny, RA3-04), F-ISO-42 (custody rule, RA3-05), ADR-005 (Queues status), ADR-006 (VC-06 results), ADR-019 and 2G (OD-31), D-80a (VC-27), 2J (OD-31 and OD-32 tests, broad-IAM J-ISO case, `ks` ownership checks, RA3-11), 2K K-M07(c) per phase, effort §6 and roadmap §5 (RA3-01 text, RA3-02).
3. Write the DU-04 ADR (or amend ADR-005 and 2H), and prepare the DU-06 ADR template with the residency settings (RA3-07, RA3-12).
4. Draft for the owner: an acceptance table for the 18 open HI assumptions (fallback, spike or measurement deadline, revert rule); DRAFT-position records for DU-20 to DU-27 and DU-28; risk R-68 and the 2K counsel-before-contract check (RA3-06, RA3-07, RA3-09); appointment records for R-DEP and the technical reviewer (RA3-10).

**Owner:**
1. Fix the V2-R0 budget: a ceiling at or above the V2-R0 estimate, or a reduced V2-R0 that fits USD 5,000 (RA3-01). Obtain and record the reviewer and pen-test rate. This closes P4-A3-17.
2. Record the technical reviewer's engagement (terms, SLA, rate) and the R-DEP appointment and retainer outside the sign-off table. This closes P4-A3-18 and confirms P4-A3-19.
3. Choose the DU-06 monitoring and email vendors (runbook Part D) and accept the ADR.
4. For each open HI assumption, accept the drafted acceptance (fallback until spike or measurement), or have runbook Parts A to C run first. Decide Queues or `ops.job` for V2-R0. This closes P4-A1-08 and meets G3.
5. Record DU-20 to DU-27 as DRAFT positions with the counsel trigger, DU-22 and DU-23 tied to the first health and first UK or EU contract, and DU-28 as provisional. Accept the R-68 risk entry.
6. Re-accept the ADRs the DA amends in step 2 (ADR-002, ADR-003 at least).
7. Mark the current sign-off rows "withdrawn: signed before Go" (closes the ambiguity of RA2-02), and reconcile the compliance row with OD-29.
8. Ask for the independent assessment to be re-run.
9. Only after a Go: each signatory signs their own row in their own PR review, naming conditions and residual items by ID (closes RA2-03).

## 6. Limits of this assessment

- This is an AI agent's documentary assessment. It is not a substitute for the contracted human technical reviewer's independent review (OD-12, K-M06), nor for the compliance reviewer's or counsel's review of the legal positions.
- It checks the documents for consistency and against the gate rule. It does not test any vendor fact, run any spike, or validate the design against running infrastructure. The pgaudit class behaviour cited in RA3-03 and the KMS policy behaviour in RA3-04 come from the assessor's knowledge of those products, and should be confirmed in runbook B3 and B7.
- The clone is shallow (history from 2026-12-04), so changes between 2026-11-24 and 2026-12-04 were judged from the documents' own revision notes. GitHub review records were read for PR #272 and #270 only.
- G4 was not re-derived; the verdict relies on the earlier assessments and the absence of changes.
- Cost figures in RA3-01 are the estimate's own figures at the owner's recorded rate; they are planning ranges, not quotes.
- Compliance content is a draft pending qualified legal and compliance review. Recommendations here are not legal advice.
