# ADR-022: Cloud provider for keys, scanner and off-site copies: AWS, with the H-AC-05 account layout (DU-04)

| | |
|---|---|
| Status | **Proposed (records the decision taken in OD-25; owner acceptance pending)**. Written rev P5c (2026-12-09) because the decisions log says DU-04 gets its own ADR when the owner takes it, and RA3-07 found it missing. |
| Date | 2026-12-09 |
| Workstream | 2H (accounts H-AC-05, DR H-9.4), 2F (security account F-D-01, keys F-7, ISO-HARD F-4.5), 2G (subprocessor G-SP-03) |
| Related | OD-02 (external cloud account accepted, 2026-11-23), OD-25 (DU-04 closed: AWS, 2026-11-24), OD-28 (Frankfurt), A-19; F-DR-04, H-DR-D; ADR-003, ADR-004, ADR-005, ADR-012, ADR-013, ADR-023; VC-10, VC-14, VC-21 to VC-26; DU-24; RA3-07 |
| Detail | [2H-infrastructure.md](../phase2/2H-infrastructure.md) H-AC-05; [2F-security.md](../phase2/2F-security.md) F-D-01; [2G-privacy.md](../phase2/2G-privacy.md) G-SP-03 |

## Context

- Supabase alone cannot crypto-shred backups: Vault keys sit in the same backups as the data. OD-02 (2026-11-23) therefore accepted an external cloud account for the KMS, the scanner container and off-site WORM copies (A-19 validated). It left the provider open as DU-04 ("AWS or equivalent").
- The design needs these services from that provider: a KMS with per-tenant keys, multi-Region keys or an equivalent DR copy, key-policy conditions on encryption context and session tags, and evidenced scheduled deletion (ADR-003, ADR-004); object storage with a compliance-mode lock (ADR-004 KS-SNAP, ADR-013 WORM); a host for one scanner container (ADR-012); federation from Vercel functions without long-lived keys (ADR-005); a managed Postgres able to host `ks` as an interim restore target (VC-25).
- The home region `R1` is Frankfurt (OD-28 for DU-06; the Vercel `fra1` pin and the Supabase `eu-central-1` region, ADR-005 decision 10).
- The DU-04 recommendation was "AWS, as in H-AC-05". The owner accepted it in OD-25 (2026-11-24, "Yes to Batch A"). This ADR records that decision; it does not re-open it.

## Options considered

| Option | Description | Pros | Cons |
|---|---|---|---|
| A (recommended, decided in OD-25) | **AWS**, organisation with separate accounts per H-AC-05, home region eu-central-1 | Every provider fact the design depends on has been read on AWS pages: multi-Region KMS keys (VC-14), encryption-context conditions on grants and key policies (VC-21, VC-23), CloudTrail fields for the detector (VC-24), Object Lock compliance mode in eu-central-1 (VC-22), lifecycle behaviour (VC-26), RDS PostgreSQL for the interim `ks` target (VC-25); Vercel documents OIDC federation to AWS (VC-10); DU-06 candidates SES and CloudWatch run in the same organisation (ADR-023) | A US-headquartered provider: account metadata (names, emails, billing) sits under the AWS Privacy Notice, outside the Region commitment; the B3, B5 and VC-24 spikes have not run |
| B | Another large cloud provider with comparable key management and retention-locked storage | Comparable services exist *(not checked in this design)* | None of the VC facts above were read for it; VC-14, VC-21 to VC-26 and the Vercel federation would all have to be re-checked; no evidence that its key-policy conditions match ISO-HARD (a) |
| C | An EU-headquartered provider | Possible residency and sovereignty argument | Key-policy conditions, multi-Region keys and compliance-mode lock not checked; scanner and federation paths unproven; adds a provider the team has no experience with |
| D | Supabase only (no external cloud) | No new provider | Rejected by OD-02: cannot crypto-shred backups, no BYOK, no off-site WORM copy |

## Decision

Option **A** (OD-25).

1. **Provider:** AWS.
2. **Account layout (H-AC-05):** one AWS organisation with the accounts `mgmt` (billing, Terraform state), `kms-prod`, `kms-nonprod`, `workloads-prod` (scanner, KS-SNAP job), `workloads-nonprod` and `offsite-prod`. `kms-*` and `offsite-*` are separate accounts so that keys never sit with the backups they protect (S7). `offsite-prod` holds the off-site exports, the WORM bucket, the `ks-snap` bucket and its own KEK `kek/ks-snap`; its root and administrators are separate from `kms-prod`, and it belongs to a provider organisation other than Supabase.
3. **Regions:** home region `R1` = eu-central-1 (Frankfurt) for KMS, scanner, SES and CloudWatch (ADR-023). The DR region is pinned to one EU region other than `R1` (for example Ireland or Paris; KMS and Supabase availability to verify there) for the `ks` standby, the KMS DR keys and the DR rebuild. The off-site bucket is in a second EU region, also not `R1`. Only eu-central-1 and the pinned DR and off-site regions are used. *(Design-authority proposal, rev P5c, not part of OD-25:)* other regions are denied by an organisation policy, with the exemption AWS global services need.
4. **Administration:** the accounts are administered separately from Supabase and Vercel, by named administrators with hardware-key MFA (2F F-D-01): R-A and R-B, or in combined-role mode the combined holder and R-DEP (ADR-021). *(Design-authority proposal, rev P5c:)* no long-lived access keys for people.
5. **Workload access:** Vercel functions reach AWS only by OIDC federation (`AssumeRoleWithWebIdentity`, VC-10), with the trust policy pinned to the Selvara team, project and environment. The key-use session and its `tkey` tag follow ADR-003 decision 9 (explicit Deny, `sts:TagSession` boundary, one-hour chaining cap).
6. **AI-services opt-out** *(design-authority proposal, rev P5c, from the DU-06 comparison; not part of OD-25)*: an AWS Organizations AI-services opt-out policy applies to every account, so that no AWS service processes Selvara content for service improvement in other countries (ADR-023).
7. **Subprocessor record:** AWS is listed in 2G G-SP-03 with the services, regions and data categories (key material, ciphertext, transient file bytes; for ADR-023 also email content and logs). DU-24 (DPA outline and subprocessor list) can proceed once DU-06 is decided.

## Consequences

- The VC facts above become AWS-specific; the spikes B3 (key policy), B5 (`ks` on RDS), VC-22 (test bucket in `R1`) and VC-24 (real CloudTrail records) run on AWS before the V2-R0 exit.
- Costs (VC-08, read 2026-12-09): KMS USD 1 a month per key and per multi-Region replica, plus USD 1 a month for each of the first two rotations, plus USD 0.03 per 10,000 symmetric requests; Object Lock storage and requests; the scanner host. 2H H-11 is recomputed with the rotation charge.
- A second infrastructure-as-code target beside Supabase and Vercel, with its own drift detection (V-004-19).
- Changing provider later means re-checking every VC fact listed in option A and re-running the ISO-HARD and KS-SNAP tests.

## Security and privacy implications

- Keys sit with a different provider and in different accounts from the data and its backups (S7, C1-02, C1-08).
- AWS's Region commitment covers customer content; account information and resource identifiers, tags and policies are not customer content and fall under the AWS Privacy Notice. Tags and resource names therefore hold no personal data; the `tkey` is opaque.
- The off-site account in a separate organisation from Supabase is what lets KS-SNAP survive a Supabase organisation loss (ADR-003, ADR-004).
- *(DRAFT for qualified review)* The international-transfer position for a US-headquartered provider processing in the EU is part of the counsel review (DU-24, DU-27).

## Verification

| ID | Check |
|---|---|
| V-022-1 | IaC and the organisation inventory show exactly the six accounts of decision 2, with `kms-*` and `offsite-*` separate, and `offsite-prod` outside the Supabase provider organisation. |
| V-022-2 | An organisation policy denies use of any region other than eu-central-1, the DR region and the off-site region (global services exempt); a test call in another region is refused. |
| V-022-3 | No IAM user holds a long-lived access key; every human administrator has hardware-key MFA; Vercel reaches AWS only through the OIDC role with a pinned `sub`. |
| V-022-4 | The AI-services opt-out policy is attached at the organisation root and reported in the release checks. |
| V-022-5 | The AWS-dependent spikes (B3, B5, VC-22 bucket in `R1`, VC-24 CloudTrail records) have recorded results before the V2-R0 exit. |

## Revision notes

| Rev | Date | Change | Source |
|---|---|---|---|
| P5c | 2026-12-09 | Written to record DU-04 as decided in OD-25. The region-deny policy, the no-access-key rule and the AI-services opt-out are design-authority proposals added here; the owner accepts or removes them with the ADR. The decisions-log ADR index needs a row for this ADR (outside this documentation pass's file scope). | OD-02, OD-25, OD-28; RA3-07; H-AC-05; assumptions-log third pass; P5-crosscheck-2026-12-09 Part 2 |
