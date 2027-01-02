# Data retention and erasure policy

Status: **draft for review by qualified legal, privacy and compliance staff** (organisation rule: regulatory content is a draft until reviewed).
Owner: the platform owner. Review: yearly, and whenever a law, a regulator's rule, a customer contract or the product's data changes.
Basis: GDPR Art. 5(1)(c) and (e) (data minimisation, storage limitation), Art. 17 (erasure) and 17(3) (exceptions), Art. 30 (records of
processing), Art. 28 (processors); UAE PDPL Federal Decree-Law 45/2021 Art. 15 (erasure); ISO/IEC 27001:2022 Annex A 5.33 (protection of
records), 8.10 (information deletion); ISO/IEC 27701 (PII retention and disposal); NIST SP 800-88 Rev. 1 (media sanitisation); FATF
Recommendation 11 (record keeping, at least five years) where a customer is a regulated entity. Periods below are proposals to confirm per
jurisdiction and per contract.

## 1. Principles

1. **Keep only what has a purpose, only as long as the purpose lasts.** Every kind of data below has an owner, a purpose, a legal basis and a
   period. Nothing is kept "in case".
2. **Two roles.** For a customer's workspace content (risks, controls, evidence, policies, vendors), the **customer is the controller** and
   Selvara is the **processor**: the customer sets periods within the minimums, and Selvara deletes on the customer's instruction or at
   contract end. For accounts, security logs and billing, **Selvara is the controller**.
3. **Erase or anonymise, never just hide.** When a period ends or an erasure request is granted, data is deleted, or, where a record must
   stay (an audit trail, an invoice), the personal data in it is irreversibly anonymised.
4. **Integrity of the audit trail.** Audit logs are append-only and hash-chained. They are never edited to erase a person. Instead they
   hold as little personal data as possible from the start, and personal data that must go is removed without breaking the chain (section 5).
5. **Legal hold beats the schedule.** A hold placed by a company admin (or by the platform for a legal claim) stops deletion of the held
   kind until released (four-eyes), as the product already enforces (`team-hold`). A hold on any kind of a company's records also stops the
   closure of that company and the deletion at the end of its contract (section 4).
6. **Backups follow.** Deleted data leaves backups by expiry of the backup cycle, never by restoring and editing a backup.

## 2. Retention schedule

"Period" starts from the event named. "Minimum" is the shortest period a company may set (shorter is refused; shortening is four-eyes).

| Data | Where | Controller | Period | Minimum | Basis / reason | At the end |
|---|---|---|---|---|---|---|
| Account profile (name, work email) | `profiles`, Supabase Auth | Selvara | While the person has any membership, then 90 days | 30 days | Contract; lets an admin reverse a mistaken removal | Erase (account and auth user); audit references stay as a pseudonymous id |
| Password hash, authenticator secrets, passkeys, recovery code hashes | Supabase Auth, `passkeys`, `recovery_codes` | Selvara | Until replaced or the account is erased | none | Security of the account | Delete immediately on replacement or erasure |
| Sessions (device, address, times) | `sessions` | Selvara | Absolute session life, then 90 days | 30 days | Security monitoring, "where you are signed in" | Delete |
| Sign-in history and security events (failed sign-ins, locks, denials) | function logs, `kv`, audit log | Selvara | 1 year | 6 months | Legitimate interest: detecting attacks (ASVS V7) | Delete (logs expire at the log store) |
| Company audit log | `audit_log` (company) | Customer | 7 years | 5 years | Customer's record keeping (ISO 27001 A.5.33, FATF R.11 where applicable) | Delete the company's chain as a whole at the end of its period or contract |
| Platform audit log | `audit_log` (platform) | Selvara | 7 years | 5 years | Accountability for staff actions | Delete as a whole |
| Workspace records: risks, controls, issues, policies (current and retired versions), vendors, audits | `ws_records` | Customer | Customer-set; proposed: closed risks and audits 7 years, retired policy versions 10 years, closed issues and access reviews 3 years | per the existing draft (`SOD_MATRIX` §14) | Customer's compliance obligations | Purge job (skips held kinds), audited |
| Incidents that ended (closed, merged or not an incident), with their timeline and notices | `ws_records` kinds `incident`, `incident-event`, `incident-notice` | Customer | 84 months from the end of the incident (a draft until privacy or legal confirms it) | 60 months | Accountability for how an incident and its notices were handled | Purge job (kind `incidents`, migration 0053); skipped under a legal hold on that kind. An open incident is never purged |
| Breach decisions and their reasons (who decided and confirmed, the outcome, and the incident's severity, type and time of awareness then) | `ws_records` kind `incident-decision` | Customer | As long as the company (owner decision of 2027-01-02; a draft until privacy or legal confirms it) | none | Showing afterwards why a breach was or was not notified | Not covered by the purge. Once its incident is gone only Company Admins read it. Deleted with the company's workspace at the end of the contract; an account erasure replaces the name of the person |
| The company's notification rules | `ws_records` kind `incident-rule` | Customer | As long as the company | none | Which rule a past notice came from | Deleted with the company's workspace at the end of the contract |
| Evidence and Trust Center files | Storage bucket | Customer | With the record they belong to | as the record | Same | Delete the object; storage provider erasure |
| Files of earlier evidence versions (WS10) | Storage bucket; `ws_records` evidence `retained` | Customer | Kept when removed from the evidence (a new version is made; nothing is deleted then), for the company's evidence period counted from the removal; with the evidence when it is deleted (two admins) | as evidence | The version history an auditor relies on (owner decision D13) | Purge job (migration 0026): taken out of the record and the object deleted; skipped under a legal hold on evidence; report-only first, like every purge |
| Requests to join that were rejected | `memberships`, `profiles` | Selvara and the customer | 3 months | 1 month | Lets an admin see a repeat request | Erase the profile if it has no other membership; keep only the alias match key (see the recommendations) |
| Alias match keys (EDGE-20) | `kv` (`aliasmatch`) | Selvara and the customer | Rejection: 3 months; removal of a member: 12 months | as set | Flags a repeat request from the same mailbox to the admins | Expire automatically. Only a keyed hash (HMAC, per company) is kept, with the date, the kind and the admin's reason for a rejection; never the address |
| Invitations | `invitations` | Customer | 30 days after use, revocation or expiry | 7 days | Operation | Delete |
| Password reset requests | `kv` (`resetReq`, `resetUsed`) | Selvara | 15 minutes / 24 hours | as set | Security (SEC-17) | Expire automatically |
| Vendor portal and Trust Center visitors (email, codes, the name, company and relationship a visitor states) | `ws_records`, `kv` | Customer | Codes: minutes; visitor records 2 years after last access | none | Access to documents and questionnaires | Delete or anonymise |
| Trust Center NDA acceptances (one record each: signer's address, stated name and company, NDA version and hash, time, network address; BP-037) | `ws_records` kind `trust-nda-acceptance` | Customer | 84 months from the acceptance (owner decision of 2026-12-26; a draft until compliance confirms it) | 60 months | Proof of who agreed to which confidentiality terms | Purge job (kind `nda`, migration 0049); never changed before then, except that a platform erasure of a member replaces the name and address |
| Former contractors (their removed record, and the work email and the day they left kept for the leavers check; BP-017) | `ws_records` kinds `contractor` (removed) and `contractor-left` | Customer | 36 months from the day they left: the company's period for "Access reviews and former contractors" (owner decision of 2026-12-26; draft for compliance review) | 12 months | Checking that a contractor who left has no account left in a connected directory | Purge job (kind `access`, migration 0049), once deletion is switched on; skipped under a legal hold on that kind. The leavers check then no longer looks for them |
| People who left a company while suspended (BP-028: user id, the time, and whether the suspension still stands; no reason, no name) | `ws_records` kind `left-suspended` | Customer | As long as the company; not covered by the retention purge (draft for compliance review) | none | The identity provider cannot give access back to someone who left while suspended; it stops applying when they leave again as an active member | Deleted with the company's workspace at the end of the contract |
| Support and help-desk questions | `support_questions`, `support_messages` | Selvara | 2 years after closing | 1 year | Service quality, dispute handling | Delete |
| Platform support access (grants, elevations) | `support_grants`, `elevations` | Selvara | 7 years | 5 years | Accountability of staff access to customer data | Delete as a whole |
| CSP violation reports | `csp_reports` | Selvara | 90 days | 30 days | Security monitoring | Delete |
| Billing: invoices, payments, tax data | `platform_records`, payment provider | Selvara | As tax law requires (commonly 6 to 10 years; confirm per jurisdiction) | per law | Legal obligation | Delete; card data never stored (hosted checkout) |
| Email delivery records | mail provider | Selvara | Provider default, at most 30 days | none | Delivery troubleshooting | Provider deletion |
| AI assistant requests | not stored by Selvara beyond the audit entry; the AI provider's retention per its terms (zero-retention option where offered) | Customer / Selvara | none in Selvara | none | Minimisation | n/a |
| Backups | database provider | Selvara | Provider cycle (keep at most 35 days) | 7 days | Recovery | Expire; restored data is re-purged before use |

## 3. Erasure on request (data subject rights)

1. **Who asks.** A person (about their account) or a customer (about its workspace, or for one of its people). Requests reach the platform
   owner through support; identity is confirmed through the account (signed in with the second factor) or the customer's admin.
2. **Deadline.** Answer within one month (GDPR Art. 12(3)); extensions only as the law allows, with reasons.
3. **Scope check.** For workspace content, Selvara acts on the customer's instruction (processor). For data Selvara controls, Selvara
   decides, applying Art. 17(3): data needed for a legal obligation (invoices), for legal claims (under a hold) or for the integrity of the
   audit trail is kept, but restricted and minimised, and the person is told what is kept and why. An account is erased only when the
   person is no longer a member of any company, active or suspended: the company offboards them first.
4. **What happens** (implementation target, see section 6):
   - the auth user, password hash, authenticators, passkeys, recovery codes and sessions are deleted;
   - the profile is anonymised: the name becomes "Former member" plus a stable pseudonym, the email is removed;
   - workspace records keep their history but show the pseudonym in place of the name;
   - audit entries keep the pseudonymous id; the person's name, email address and client address in them are removed without breaking the chain (section 5);
   - the action is itself audited (`privacy.erasure.completed`) without the erased values; the reasons for asking for, deciding or
     cancelling it are refused when they hold the person's name or address, because the log keeps them.
5. **Re-joining.** After erasure the email address may join again as a new person; nothing of the erased account returns.

## 4. End of contract

When a company's contract ends: export offered for 30 days (data portability), then the company's workspace, files, settings and audit log
are deleted, except what the law requires Selvara to keep (billing). Deletion is confirmed to the customer in writing.

Built (GAP-077, migration 0022, control ACC-15): two platform super admins close the company (four eyes); it is suspended at once and its
admins and owners may read and export for 30 days (a cancellation in that time, also four eyes, restores it); a company admin also decides a
flagged export another person asked for, allow once or refuse, so that the data can leave; a block on exports with secret-looking values
that was in force when the closure started stays in force, so an export it covers is refused at once; then the daily purge job has the
database delete the workspace records, files named in them, settings, memberships, invitations, requests and the company's audit chain,
after a platform audit entry, keeping the company's code and name and its billing records. The written confirmation to the customer is still
sent by a person. During the 30 days nothing outside the workspace serves the company's data any more: its vendor portal, public Trust
Center, Trust Center documents for members outside administration, API keys and webhook deliveries are not available, and no new invoice or
payment link is issued; invoices already issued are kept as billing records (`server/closing.ts`, `server/billing.ts`). Cancelling the
closure gives all of it back.

A legal hold stops all of this (BP-010, migration 0047, controls GOV-04 and ACC-15). While any kind of the company's records is under a hold,
the request to close and its approval are refused, and the database refuses the deletion on the day. During the 30 days a company admin may
place a hold (never release one or change a period), which stops the deletion until it is released. A closure held past its window is
cancelled first (four eyes), which gives the admins access to release the hold; a company that was suspended before its closure must then
also be reactivated. Platform staff see which kinds of record are held, never the reason or who placed the hold.

## 5. Erasure and the hash-chained audit log

The audit log's chain hashes each entry, so editing a past entry breaks verification by design. To reconcile erasure with integrity (owner's
decision, 2026-11-26: this design in place of per-person encryption keys):

1. **Minimise at source:** entries name people by their member id and display name only; no emails, addresses beyond the client IP, or
   free-text personal data where avoidable.
2. **Personal fields outside the chain hash (migration 0014, built):** from chain version 2, an entry's hash covers a salted hash of its
   personal fields (actor name, free-text target, client address), with a random salt per entry, plus the fields that are not personal.
   Erasure (`audit_redact_person`, platform super admins with a live elevation only) replaces the person's name with a pseudonym ("Former
   member · M-…"), removes their email address and their client address, and deletes the salt. The chain still verifies; the erased values
   can no longer be confirmed or guessed from the stored hash. Entries where someone else acted but the person is named keep that actor's
   name and address; those fields are then no longer individually verifiable, which is recorded (`redacted_ms`).
3. **Entries written before migration 0014 (chain version 1)** hash the personal fields directly and cannot be changed. Erasure keeps them as
   they are under Art. 17(3)(b) and (e), restricted to admins and auditors, until their retention ends; the person is told so. "Auditors"
   means an engagement's External Auditor, for the period of the log a Company Admin shares with that engagement and only while their
   access is live (GAP-071); Company Admins read the whole log, and platform staff read it only in a support session on the company's grant.
4. Deleting a whole chain at the end of its period (or contract) is allowed and audited at the platform level.
5. **What changed, field by field (chain version 3, migration 0024, WS7):** entries may also name their record, a delegator and the fields
   that changed. People in them are user ids, never names or email addresses (an id is pseudonymous: erasure pseudonymises the profile it
   points to, so Activity then shows "Former member · M-…"); statuses, dates and similar values are stored as they are. `changes` can hold
   free text a person wrote (a not-applicable justification, a note), so it is committed through the same salted hash as the actor, target
   and address, and `audit_redact_person` rewrites the person's name and address in it exactly as in the target (JSON-escaped, so it stays
   valid JSON). The record, the delegator's id and the hash itself are not personal and are kept, so the chain still verifies after an
   erasure. Values are clipped (300 characters a field, 40 fields).
6. **Display preferences (WS7):** a person's chosen time zone is kept with their other preferences (as the guided tours setting) until the
   account is erased; the company's default zone is a workspace record and goes with the company.

## 6. Implementation status and gaps

| Part | Status |
|---|---|
| Schedule, minimums, four-eyes shortening, legal hold (company workspace) | **Built on the server** (EDGE-19, migration 0016, controls GOV-03 and GOV-04): periods and holds per company in `tenant_settings.retention`, rules in `src/lib/retention.ts` (shared with the demonstration's `features/team/services/governance.ts`), routes `team/retention`; shorter periods and hold releases through the company approvals engine (`team-retention`, `team-hold`) |
| Session, reset and code expiry | Built |
| Account erasure and anonymisation | **Built** (EDGE-19, migration 0015, control ACC-29): platform super admins only, four-eyes, blocked at once; after 14 days a super admin completes it, and all of them are reminded on that day and weekly until it is done (job 30; the time limit is a draft for privacy and legal review). Differences from section 3: requests reach the platform through support (no self-service); the person must first be offboarded by every company, also where their access is suspended (the database refuses it too: migrations 0015 and 0049); deleted (tombstoned) workspace records keep the name until their purge; the sign-in account is emptied and blocked rather than deleted, because records keep its id |
| Erasable audit entries (section 5) | **Built** for entries written after migration 0014; older entries kept as section 5 says; version 3 entries' `changes` are redacted too (0024) |
| Purge job (server, skips holds, audited) | **Built** (EDGE-19, migration 0017, control GOV-06): daily (Vercel Cron, `CRON_SECRET`); the database decides what is past its period and skips held kinds; report-only for its first 30 days; deletion is switched on with four-eyes between platform super admins (checked again by the database) and off at once; every run in the platform's audit log, every deletion in the company's, with ids; files named in deleted records are removed from storage. Covered: closed risks, issues and access reviews, removed evidence and its deletion records, files of earlier evidence versions removed from use longer ago than the evidence period (WS10, decision D13, migration 0026; the evidence itself stays), superseded policy versions, rejected requests to join (marked from migration 0017; earlier ones are kept) and decided invitations, ended sessions, notices, CSP reports, expired short-lived entries, Trust Center NDA acceptance records (kind `nda`, migration 0049), the addresses kept of former contractors for the leavers check (kind `access`, migration 0049), incidents that ended with their timeline and notices (kind `incidents`, migration 0053). **Not covered by decision:** breach decisions, which are kept until the company is deleted. **Not covered yet:** audit log entries (counted only: removing entries from the hash chain needs a checkpoint design, owner decision open); evidence still in use (only removed evidence); records of other modules (vendors, audits, questionnaires) until their closed states are mapped |
| End of contract (section 4) | **Built** (GAP-077, migration 0022, control ACC-15): close with four eyes, 30-day export window for admins and owners, cancellable with four eyes, then deleted by the purge job through `close_company_delete` (checks the approval, the 30 days and, since migration 0047, that no legal hold is active; platform entry first; billing kept). Files not named in a record (none are kept by design) are not listed from storage |
| Backups at most 35 days | Provider setting: to confirm |
| Records of processing (Art. 30) | The product has a RoPA module for customers; Selvara's own RoPA to be written from this schedule |

## 7. Disposal standard

Database rows: deleted with `delete` (and vacuumed by the database), never only flagged, once a period ends (workspace records are first
soft-deleted for the audit trail, then purged). Storage objects: deleted through the provider's API. Logs: expire at the log store.
Media: handled by the cloud providers under their certified processes (NIST SP 800-88 equivalent); no Selvara-owned physical media.
