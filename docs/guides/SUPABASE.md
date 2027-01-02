# Supabase setup (production authentication)

Selvara's production sign-in runs in its own server routes (`front-end/src/pages/api`, code in `front-end/src/server`). Supabase provides two things behind them:

- **Supabase Auth** holds identities, password hashes and authenticator (TOTP) factors.
- **Supabase Postgres** holds Selvara's own controls: profiles and approvals, sessions, alerts, recovery codes, passkeys, lockout and network-blocking counters, and the append-only audit log.

The browser never talks to Supabase. It talks to `/api` with a Secure, HttpOnly, SameSite=Strict session cookie. The rules and the API contract are in [CONTROLS.md](../security/CONTROLS.md).

Decisions so far (2026-11):
- Supabase Auth sits behind our API.
- Region: Frankfurt (eu-central-1).
- Two projects, staging and production, on the Free plan.
- Supabase's built-in email for now.

> **Never paste keys into chat, issues or the repository.** The service-role key bypasses every database rule. It belongs only in Vercel's encrypted environment variables.

## 1. Create the projects (you)

1. In the Supabase dashboard, create two projects: `selvara-staging` and `selvara-production`.
   - Region: **Central EU (Frankfurt)**.
   - Use a strong database password and keep it in your password manager.
2. For each project, note these values under Project Settings → API:
   - **Project URL** (not secret)
   - **anon public key** (not secret, but keep it to Vercel)
   - **service_role key** (SECRET)

## 2. Create the tables (you, or `supabase db push`)

In **each** project (staging and production separately), open SQL Editor → New query and run these files in order, each as a whole:

1. [`supabase/migrations/0001_selvara_auth.sql`](../../supabase/migrations/0001_selvara_auth.sql): the tables and their rules.
2. [`supabase/migrations/0002_service_role_grants.sql`](../../supabase/migrations/0002_service_role_grants.sql): table access for the server's role only. Some projects do not grant it automatically, and every request then fails.
3. [`supabase/migrations/0003_tenancy_foundation.sql`](../../supabase/migrations/0003_tenancy_foundation.sql): companies, memberships, approvals, elevation, the hash-chained audit log, and the `selvara_app` database role bound by row level security ([design](../architecture/BACKEND_FOUNDATION.md)).
4. [`supabase/migrations/0004_company_sessions.sql`](../../supabase/migrations/0004_company_sessions.sql): per-company sign-in settings, joining a company by its code, platform staff, and the `bootstrap_company` function for the first company (section 5b).
5. [`supabase/migrations/0005_team_changes.sql`](../../supabase/migrations/0005_team_changes.sql) (from v0.1.10): invitations, the `add_company_admin` function (section 5c), and it **drops the old `profiles.role` column** (roles come from memberships and platform staff since 0004). Run it just before you deploy v0.1.10: v0.1.10 refuses a database without it, and v0.1.9 cannot add new people once the column is gone.

6. [`supabase/migrations/0006_platform_console.sql`](../../supabase/migrations/0006_platform_console.sql) (from v0.1.11): the Admin Console. Company creation, suspension and reactivation through a second platform super admin's approval, one elevation at a time, and the platform audit log check. The database itself refuses these changes unless the caller is an active platform super admin with a live elevation. Run it just before you deploy v0.1.11 (v0.1.11 refuses a database without it; v0.1.10 keeps working with it).

7. [`supabase/migrations/0007_support_access.sql`](../../supabase/migrations/0007_support_access.sql) (from v0.1.12): support access. A company admin gives Selvara support a read-only grant (8 hours at most, revocable) in Team & Rules, Support access; platform staff then open a support session in that company (reason, ticket, 60 minutes at most) from Customers & Usage, Support access. The database shows a company to platform staff only during such a session, refuses every platform write to company data, and writes the session and each view to the company's own audit log. Run it just before you deploy v0.1.12 (v0.1.12 refuses a database without it; v0.1.11 keeps working with it).

8. [`supabase/migrations/0008_workspace_records.sql`](../../supabase/migrations/0008_workspace_records.sql) (production programme, group 1, from v0.2.0): the workspace modules' records (Frameworks, Controls and Tests, Evidence; later groups add theirs), one row per record, walled off per company by row level security, never deleted (a removed record keeps its row), read-only to platform staff. Evidence **files** are not stored in the database but in Supabase Storage (section 4d). Run it with the release that needs schema version 8.
9. [`supabase/migrations/0009_company_audit_verify.sql`](../../supabase/migrations/0009_company_audit_verify.sql) (production programme, group 5, from v0.2.0): lets a company admin verify their own company's audit chain from the workspace Audit log. Run it with the release that needs schema version 9.
10. [`supabase/migrations/0010_platform_records.sql`](../../supabase/migrations/0010_platform_records.sql) (production programme, group 8a, from v0.2.0): the platform's own records for the Admin Console billing ledger, exchange rates and tax, and invoice numbers. Only an elevated platform super admin (or the verified payment webhook, for payments) may write them; a company reads only its own billing rows. Schema version 10.
11. [`supabase/migrations/0011_help_questions.sql`](../../supabase/migrations/0011_help_questions.sql) (reference review R4, from v0.2.5): questions to Selvara support from the Help centre. A company member reads only their own questions; platform staff read and answer every question in the Admin Console (Customers, Support questions). Nothing is deleted, and messages are never changed. Run it just before you deploy v0.2.5 (v0.2.5 refuses a database without it). Schema version 11.
12. [`supabase/migrations/0012_csp_reports.sql`](../../supabase/migrations/0012_csp_reports.sql) (from v0.3.2): reduced reports of what the content security policy blocked in browsers (directive, blocked origin or inline/eval, page path, script file and line; no person, address or code sample). Browsers add them through one database function that counts identical reports, keeps at most 500 rows and removes rows not seen for 30 days; only platform staff read them (Admin Console, Platform Security). Run it on `selvara-staging` before the staging deploy that needs it, and on production just before you deploy v0.3.2 (the server refuses a database without it). Schema version 12.
13. [`supabase/migrations/0013_join_domains.sql`](../../supabase/migrations/0013_join_domains.sql) (EDGE-20): the email domains a company accepts requests to join from (`tenant_settings.join_domains`, empty by default, which accepts any domain as before), at most 20, each checked by the database. Run it on `selvara-staging` before the staging deploy that needs it, and on production just before the release that includes it (the server refuses a database without it). Schema version 13.
14. [`supabase/migrations/0014_audit_pii_hash.sql`](../../supabase/migrations/0014_audit_pii_hash.sql) (EDGE-19): audit entries that can be erased without breaking the hash chain. New entries hash a salted hash of their personal fields; earlier entries are unchanged and still verify. Adds `audit_redact_person`, which only an elevated platform super admin may run (the erasure workflow that uses it comes later). Run it on `selvara-staging` before the staging deploy that needs it, and on production just before the release that includes it (the server refuses a database without it). Schema version 14.
15. [`supabase/migrations/0015_account_erasure.sql`](../../supabase/migrations/0015_account_erasure.sql) (EDGE-19): account erasure. Adds the status `Erased` to profiles and `erase_person`, which only an elevated platform super admin may run (the Admin Console's Account erasure, after a second super admin approved and 14 days passed). Run it on `selvara-staging` before the staging deploy that needs it, and on production just before the release that includes it (the server refuses a database without it). Schema version 15.
16. [`supabase/migrations/0016_retention_settings.sql`](../../supabase/migrations/0016_retention_settings.sql) (EDGE-19): data retention settings and legal holds per company (`tenant_settings.retention`, checked by `valid_retention`). Company admins change them in Team & Rules, Retention; shorter periods and hold releases wait for a second admin. Nothing is deleted yet: the purge job comes in a later release. Run it on `selvara-staging` before the staging deploy that needs it, and on production just before the release that includes it (the server refuses a database without it). Schema version 16.
17. [`supabase/migrations/0017_retention_purge.sql`](../../supabase/migrations/0017_retention_purge.sql) (EDGE-19): the retention purge job. Adds `retention_purge`, which only the scheduled job may run (`app.system = 'retention-purge'`), the draft defaults `retention_defaults` (must match `src/lib/retention.ts`), and `memberships.rejected`. The database reads each company's periods and holds and refuses to delete unless deletion was switched on with four-eyes between platform super admins and the first 30 days of runs were report-only. Set `CRON_SECRET` in Vercel for the job to run. Run it on `selvara-staging` before the staging deploy that needs it, and on production just before the release that includes it (the server refuses a database without it). Schema version 17.

The later migrations are named in the deploy notes of the release that needs them (CHANGELOG.md). Paging phase 2 adds one:

- [`supabase/migrations/0028_ws_paging_indexes.sql`](../../supabase/migrations/0028_ws_paging_indexes.sql) (paging phase 2, schema version 28): indexes on the workspace records for lists read a page at a time (the paging order, and a record's status, owner and person). Run it after 0027, on `selvara-staging` first, **before** deploying the code that needs schema 28 (the server refuses an older database: `SCHEMA_OUTDATED`). It adds indexes only (no table, column, function or policy changes), so the release before it keeps working on it. While it builds the indexes, writes to `ws_records` wait (reads continue): a few seconds for a few hundred thousand records. On a large database, build them first with `CREATE INDEX CONCURRENTLY`, one at a time, as the file's header explains, then run the file. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 28, and `select indexrelid::regclass from pg_index where not indisvalid;` returns no row.
- [`supabase/migrations/0029_trusted_networks.sql`](../../supabase/migrations/0029_trusted_networks.sql) (Low batch 9c, schema version 29): each company's trusted office networks (`tenant_settings.trusted_nets`, GAP-064), with a check that keeps the list to at most 20 entries, each an exact IPv4 address or one /24 network with an id and an office name. Run it after 0028, on `selvara-staging` first, **before** deploying the code that needs schema 29 (the server refuses an older database: `SCHEMA_OUTDATED`). It adds one column with a default and its check, which the release before it never reads, so that release keeps working on it. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 29, and `select count(*) from public.tenant_settings where trusted_nets <> '[]'::jsonb;` returns 0 until a company trusts a network. Nothing is trusted after the migration: the old platform-wide `settings/trusted` key is no longer read.
- [`supabase/migrations/0030_elevation_expiry_job.sql`](../../supabase/migrations/0030_elevation_expiry_job.sql) (Low batch 3a follow-up, schema version 30): `close_ran_out_elevations`, which only the scheduled jobs may call (no person, the platform flag and `app.system = 'retention-purge'`), so the daily job (`cron/purge`) closes and records platform elevations whose holder never came back (GAP-086). It closes only elevations whose end time has passed by the database's own clock, at their end time, 50 a call. Run it after 0029, on `selvara-staging` first, **before** deploying the code that needs schema 30 (the server refuses an older database: `SCHEMA_OUTDATED`). It adds one function, which the release before it never calls, so that release keeps working on it. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 30, and `select count(*) from public.elevations where tenant_id is null and ended_ms is null and expires_ms < (extract(epoch from now()) * 1000)::bigint;` returns 0 after the next daily run.
- [`supabase/migrations/0031_reinvite_support_redaction.sql`](../../supabase/migrations/0031_reinvite_support_redaction.sql) (Low batch 8, schema version 31): `platform_reinvite_first_admin` creates a new first admin's invitation for an active company with no active admin, no open admin invitation and no open invitation for that address, once a second elevated super admin approved (GAP-078), and `platform_admin_invite_link` emails that invitation too; workspace records and their counters use `app_ws_tenant()`, never a company with the platform flag, so platform staff never read them even in a support session (GAP-015); `audit_redact_person` rewrites only whole-word matches in the companies the person belonged to or was invited to and the platform log, plus entries they acted in, and records the entry numbers per log (`privacy.audit.redacted`, GAP-070).
- [`supabase/migrations/0032_first_admin_invite_rule.sql`](../../supabase/migrations/0032_first_admin_invite_rule.sql) (GAP-078 follow-up, owner decision 2026-12-06, schema version 32): only an open admin invitation, or an open invitation for the same address, stops a new first admin. `platform_companies()` also returns `pending_admin_invites` (the company's admin invitations still open); every earlier column, its security and its grants stay as 0006 made them. `platform_reinvite_open_invite` tells an elevated super admin which open invitation stops a request (`admin-invite` or `address-invite`). Run it after 0031, on `selvara-staging` first, then on production, **before** deploying the code that needs schema 32 (the server refuses an older database: `SCHEMA_OUTDATED`). Run the file as a whole: it drops `platform_companies()` and creates it again with the new column (a function's columns cannot be changed in place), in one transaction. The release before it reads that function's columns by name and never calls the new function, so it keeps working on it. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 32, and `select pg_get_function_result('public.platform_companies()'::regprocedure);` ends with `pending_admin_invites bigint)`.
- [`supabase/migrations/0033_billing_admin_role.sql`](../../supabase/migrations/0033_billing_admin_role.sql) (Billing admin, owner decision 2026-12-06, schema version 33): the company role `billing` (Billing admin). `memberships.role` and `invitations.role` also accept `billing` (each table's role check is dropped and added again, wider, as `memberships_role_check` and `invitations_role_check`; every other value is refused as before), and `company_billing_request` (0010) accepts an active Billing admin of the session's company as it accepts an active admin: the same two kinds, the same record, the same grants. No other function changes: the audit verification (0009, 0020), the closing access (0022) and the admins listed to platform staff (0010) keep their roles. Run it after 0032, on `selvara-staging` first, **before** deploying the code that needs schema 33 (the server refuses an older database: `SCHEMA_OUTDATED`). The release before it never writes the new role and calls the replaced function with the same arguments, so it keeps working on it. Adding the wider checks reads each table once under a short lock. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 33, and `select pg_get_constraintdef(oid) from pg_constraint where conname = 'memberships_role_check';` lists `'billing'`.
- [`supabase/migrations/0034_company_owner.sql`](../../supabase/migrations/0034_company_owner.sql) (Company Owner, deputy and platform-assisted approval, owner decisions 2026-12-17 and 2026-12-18, schema version 34): `memberships.designation` (`owner` or `deputy`, only on an active admin; one of each per company, unique partial indexes `memberships_one_owner` and `memberships_one_deputy`). A trigger clears the designation of a member who stops being an active admin; another gives a company with an active admin and no owner one (the deputy, else the longest-serving active admin) and audits the succession (`company.owner.succeeded`). Every company with an active admin gets its owner when the migration runs (the longest-serving admin, not audited). `platform_assist_requests()` (platform super admins) lists the pending people decisions filed for the platform (approver `platform`: `team-invite`, `team-role`, `team-owner`) with the request only; `platform_assist_decide(approval, approve, reason)` (an elevated super admin, a reason of at least 10 characters) checks again under a lock that the company has no eligible approver, applies the change and writes the company's entries. Run it after 0033, on `selvara-staging` first, **before** deploying the code that needs schema 34. The release before it never reads the new column, so it keeps working on it. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 34, and `select count(*) from public.tenants t where exists (select 1 from public.memberships m where m.tenant_id = t.id and m.role = 'admin' and m.status = 'Active') and not exists (select 1 from public.memberships m where m.tenant_id = t.id and m.designation = 'owner');` returns 0.
- [`supabase/migrations/0035_governance_settings.sql`](../../supabase/migrations/0035_governance_settings.sql) (governance settings registry, owner decisions 2026-12-17 and 2026-12-18, schema version 35): `tenant_settings.governance` (jsonb: the company's values and delegates, written by the server under row level security) and `governance_platform` (a company's plan tier and locks; read by the company's members and platform staff, never written directly). `platform_set_governance(approval)` applies an approved `platform-governance` request: it needs an elevated platform super admin who voted on it and did not ask for it, reads the tier and locks from the request, refuses a request already applied, and writes the company's entry (`governance.platform.changed`). Run it after 0034, on `selvara-staging` first, **before** deploying the code that needs schema 35. The release before it never reads the new column or table. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 35.
- [`supabase/migrations/0036_scheduler.sql`](../../supabase/migrations/0036_scheduler.sql) (the scheduler, owner decisions 2026-12-17 and 2026-12-18, schema version 36): `scheduler_tenants()` gives every active company's id and `scheduler_log(action, target, at)` writes `system.job.run` or `system.job.failed` in the platform's log, both for the scheduled jobs only (no person, the platform flag and `app.system = 'retention-purge'`, as 0027). No table changes: what a job already sent is a `job-stamp` workspace record in each company. Run it after 0035, on `selvara-staging` first, **before** deploying the code that needs schema 36 (it adds the hourly `/api/cron/tick` to `vercel.json`). Safe to run twice. To check: `select max(version) from public.schema_version;` returns 36.
- [`supabase/migrations/0037_member_duties.sql`](../../supabase/migrations/0037_member_duties.sql) (duties, the split role model, owner decision 2026-12-17 item 2, schema version 37): `memberships.duties`, the extra duties a company admin added to a member (only known values; Workspace Admin is never stored, it comes with the Company Admin role). A trigger clears them when the member leaves or moves to a role that holds no duties. Written by the server under row level security; the privileged additions are approved through the approvals engine (kind `team-duty`). Run it after 0036, on `selvara-staging` first, **before** deploying the code that needs schema 37. The release before it never reads the column. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 37.
- [`supabase/migrations/0038_outside_access.sql`](../../supabase/migrations/0038_outside_access.sql) (outside access expiry, phase 3a, schema version 38): `memberships.last_active_ms`, when the member last signed in or opened the app (at most once an hour), for the dormant-account job. Existing active members start counting from the migration. The rest of phase 3a lives in workspace records and governance settings. Run it after 0037, on `selvara-staging` first, **before** deploying the code that needs schema 38. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 38.
- [`supabase/migrations/0039_elevation_session.sql`](../../supabase/migrations/0039_elevation_session.sql) (platform elevation bound to its session, phase 4a, schema version 39): `elevations.session_hash`, a keyed hash of the session that started a platform elevation. The server accepts an elevation only in that session. An elevation live when the migration runs has none and is not accepted: the person elevates again. Run it after 0038, on `selvara-staging` first, **before** deploying the code that needs schema 39. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 39.
- [`supabase/migrations/0040_company_domains.sql`](../../supabase/migrations/0040_company_domains.sql) (verified email domains, SSO phase S1, owner decisions 2026-12-18, schema version 40): the table `company_domains`, each company's email domains with their random ownership challenge, status (Pending, Verified, Unverified), check times and failed re-checks. A partial unique index keeps a domain Verified in one company at most. Members of the company read its rows, its active admins write them through the server, and the scheduler (no person) records re-checks; nobody else sees them. Run it after 0039, on `selvara-staging` first, **before** deploying the code that needs schema 40. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 40.
- [`supabase/migrations/0041_membership_source.sql`](../../supabase/migrations/0041_membership_source.sql) (SCIM provisioning, SSO phase S4, owner decisions 2026-12-18, schema version 41): the column `memberships.source` (`invite`, `join`, `scim`, `jit`, or empty for memberships made before it), so a membership the identity provider created can be told apart. SCIM tokens, the links to the identity provider's users and held changes are workspace records (`ws_records`), under the existing row level security. Run it after 0040, on `selvara-staging` first, **before** deploying the code that needs schema 41. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 41.
- [`supabase/migrations/0042_sso_sessions.sql`](../../supabase/migrations/0042_sso_sessions.sql) (single sign-on with OpenID Connect, SSO phase S2b, schema version 42): the columns `sessions.auth_method` (`password` or `sso`) and `sessions.sso_connection`, and the function `sso_tenant_of_domain(p_domain)` (executable by the server's role only) that finds the company of a Verified domain for the sign-in page. Connections and identity links are workspace records (`ws_records`). After single sign-on, the server starts a short Supabase session for the person only to run the authenticator step (an admin magic link it verifies at once; no email is sent), then signs it out, as after a password. Run it after 0041, on `selvara-staging` first, **before** deploying the code that needs schema 42. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 42.
- [`supabase/migrations/0043_assisted_sso_setting.sql`](../../supabase/migrations/0043_assisted_sso_setting.sql) (platform-assisted "Single sign-on required", schema version 43): replaces `platform_assist_requests()` and `platform_assist_decide(approval, approve, reason)` with versions that also list and decide a company's `team-setting` request for `sso.enforce` while the company has no second admin, writing the setting in the decision's transaction. Nothing else changes. Run it after 0042, on `selvara-staging` first, **before** deploying the code that needs schema 43. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 43.
- [`supabase/migrations/0044_member_manager.sql`](../../supabase/migrations/0044_member_manager.sql) (a member's manager, schema version 44): the nullable column `memberships.manager` (another member's user id, never the member's own: a check constraint). Run it after 0043, on `selvara-staging` first, **before** deploying the code that needs schema 44. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 44.
- [`supabase/migrations/0045_credential_storage_check.sql`](../../supabase/migrations/0045_credential_storage_check.sql) (credential storage, measured: gap G5, ADR-006 VC-31 and VC-32; schema version 45): one read-only function, `platform_credential_storage()`, for platform super admins. It counts password hashes by algorithm and bcrypt cost, and verified TOTP secrets by stored shape (encrypted envelope, plain base32), and returns counts only. If its owner cannot read `auth.users` or `auth.mfa_factors` on the project, it answers `unreadable` instead of failing. Run it after 0044, on `selvara-staging` first, **before** deploying the code that needs schema 45. Safe to run twice. To check: `select max(version) from public.schema_version;` returns 45. Then, signed in as a platform super admin, open Admin Console › Platform Security › Credential storage, measured, and record the two results in the ASVS register (VC-31, VC-32).
- [`supabase/migrations/0046_magic_link_invitation_context.sql`](../../supabase/migrations/0046_magic_link_invitation_context.sql) (sign-in links by email and the invitation page's context: CONTROLS AUTH-30 and AUTH-31; schema version 46): `sessions.auth_method` also allows `magic`, and one read-only function, `invitation_context()`, returns the company, role, inviter and expiry of a pending invitation to the holder of its link (never the invited address). Run it after 0045, on `selvara-staging` first, then on `selvara-production`, **before** deploying the code that needs schema 46. Safe to run twice, and while v0.5.0 is live. To check: `select max(version) from public.schema_version;` returns 46. Sign-in links also need the email service (`MAIL_PROVIDER`, `MAIL_API_KEY`, `MAIL_FROM`): without it no link is sent.
- [`supabase/migrations/0047_closure_hold_scheduler_run.sql`](../../supabase/migrations/0047_closure_hold_scheduler_run.sql) (legal holds stop a company closure, and the scheduler's last run is kept: BP-010 and BP-011, CONTROLS GOV-04, ACC-15 and LOG-14; schema version 47): `company_close_block` also refuses while a legal hold is active; `platform_company_holds()` gives platform staff the kinds of record held for each company, never the reason; `scheduler_record_run()` keeps the scheduler's last run and its last run with the daily jobs (the scheduled jobs only), and `scheduler_last_run()` reads both. No table changes. Run it after 0046, on `selvara-staging` first, then on `selvara-production`, **before** deploying the code that needs schema 47. Safe to run twice, and while the previous release is live. Running 0022 again puts its `company_close_block` back: run 0047 again after it. To check: `select max(version) from public.schema_version;` returns 47. After the deploy, `GET /api/system/jobs` answers 503 `never run` until the first daily run (04:07 UTC) has completed. It then answers 200 `ok` when every job succeeded, which in production needs the audit checkpoint's keys and the bucket (4d, 4j).
- [`supabase/migrations/0048_audit_chain_daily_check.sql`](../../supabase/migrations/0048_audit_chain_daily_check.sql) (the daily check of every audit chain: BP-032, CONTROLS LOG-05 and LOG-14; schema version 48): `audit_chain_check_due()`, `audit_chain_check_step()` and `audit_chain_check_anchors()` (the scheduled jobs only) verify each chain from the entry verified last, in full about every week, and against the previous signed checkpoint; `audit_chain_check_clear()` ends the record of a broken chain (an elevated platform super admin only, after a second one approved). It adds functions only: no table and no existing function changes. Run it after 0047, on `selvara-staging` first, then on `selvara-production`, **before** deploying the code that needs schema 49. Safe to run twice, and while the previous release is live. To check: `select max(version) from public.schema_version;` returns 48.
- [`supabase/migrations/0049_nda_acceptance_records.sql`](../../supabase/migrations/0049_nda_acceptance_records.sql) (the lasting record of each Trust Center NDA acceptance: BP-037, CONTROLS ACC-54; schema version 49): a trigger on `ws_records` refuses any change of such a record; `valid_retention`, `retention_defaults` and `retention_purge` also know the kind `nda` (84 months, never less than 60: a draft for compliance review); `retention_purge` also covers a former contractor's removed record and the address kept of them, under the kind `access` (36 months by default, never less than 12: BP-017); `erase_person` also refuses while the person is a suspended member of a company (BP-028, CONTROLS ACC-29). No table changes. Run it after 0048, on `selvara-staging` first, then on `selvara-production`, **before** deploying the code that needs schema 49. Safe to run twice, and while the previous release is live. Running 0015, 0016, 0017, 0018 or 0026 again puts their functions back: run 0049 again after them (after 0015 run 0018 first). It replaces a trigger on `ws_records`, which needs a short lock: run it in a quiet period, not during the purge job (03:17 UTC), with `set lock_timeout = '5s';` as the first line of the same run, and run it again if it stops at that limit. To check: `select max(version) from public.schema_version;` returns 49. **A project that ran an earlier copy of 0049 must run it again:** the file changed after its first version (`erase_person`, then the former contractors in `retention_purge`). The version number stays 49, so neither the query above nor the server can tell. This read-only check can, and returns `true`, `true` on the current copy; if either is `false`, run 0049 again:

  ```sql
  select position('w.kind = ''contractor''' in pg_get_functiondef('public.retention_purge(boolean)'::regprocedure)) > 0 as purge_ok, position('still a suspended member' in pg_get_functiondef('public.erase_person(uuid,text)'::regprocedure)) > 0 as erase_ok;
  ```
- [`supabase/migrations/0050_owner_keeps_admin_and_mfa_people.sql`](../../supabase/migrations/0050_owner_keeps_admin_and_mfa_people.sql) (the Company Owner keeps admin in platform-assisted decisions, and who platform staff may reset the MFA of: SOD_MATRIX sections 4 and 23, CONTROLS ACC-06 and ACC-39; schema version 50): replaces `platform_assist_decide(approval, approve, reason)`, which refuses a role change that would take the admin role from the Company Owner and closes that request, and closes the open role and offboarding requests about the new owner when it applies a transfer; adds the read-only `platform_mfa_reset_people()`, which lists for platform staff the active admins and owners and every active member of more than one company. No table and no data changes. Run it after 0049, on `selvara-staging` first, then on `selvara-production`, **before** deploying the code that needs schema 50 (the server refuses an older database: `SCHEMA_OUTDATED`). Safe to run twice, and while the previous release is live. Running 0034 or 0043 again puts its `platform_assist_decide` back: run 0050 again after it (after 0034 run 0043 first). To check: `select max(version) from public.schema_version;` returns 50. The version number stays 50 after a re-run of 0034 or 0043, so also run this read-only check, which returns `50`, `true`, `true` when both functions are the ones of 0050; if either is not `true`, run 0050 again:

  ```sql
  select (select max(version) from public.schema_version) as version, position('the person is now the Company Owner' in pg_get_functiondef(to_regprocedure('public.platform_assist_decide(uuid,boolean,text)'))) > 0 as decide_ok, position('having count(*) > 1' in pg_get_functiondef(to_regprocedure('public.platform_mfa_reset_people()'))) > 0 as people_ok;
  ```
- [`supabase/migrations/0051_governance_rights_and_support_ends.sql`](../../supabase/migrations/0051_governance_rights_and_support_ends.sql) (the right to manage governance settings ends with the Company Admin role, and the end of every support session is recorded: SOD_MATRIX sections 2 and 24, CONTROLS ACC-16 and ACC-40; schema version 51): adds a trigger on `memberships` that takes the delegated right off a member who stops being an active Company Admin and records it, a trigger on `tenant_settings` that keeps only active Company Admins in the list, a trigger on `elevations` that records a support session ended by a revoke or by its time in the company's log and the platform's, and `close_ran_out_support_session()`, for the scheduled jobs only. No table changes. Once, it takes off the rights of people who are not active Company Admins and records each (`governance.delegate.removed`, by System); no other data changes. Run it after 0050, on `selvara-staging` first, then on `selvara-production`, **before** deploying the code that needs schema 51 (the server refuses an older database: `SCHEMA_OUTDATED`). Safe to run twice, and while the previous release is live. To check, this read-only query returns `51`, `3`, `true` and `0` (the three triggers are on, the job's function exists, and no right is left over). It does not look at 0050: when 0050 is run for the same release, run its check too, which then returns `51`, `true`, `true`:

  ```sql
  select (select max(version) from public.schema_version) as version, (select count(*) from pg_trigger where tgname in ('membership_settings_right_end', 'settings_delegates_active', 'support_session_ended') and tgenabled = 'O') as triggers_on, to_regprocedure('public.close_ran_out_support_session()') is not null as job_ok, (select count(*) from public.tenant_settings s cross join lateral jsonb_array_elements_text(coalesce(s.governance -> 'delegates', '[]'::jsonb)) as d(id) where not exists (select 1 from public.memberships m where m.tenant_id = s.tenant_id and m.user_id::text = d.id and m.role = 'admin' and m.status = 'Active')) as left_over;
  ```
- [`supabase/migrations/0052_assisted_member_resets.sql`](../../supabase/migrations/0052_assisted_member_resets.sql) (the MFA reset or password recovery of an ordinary member that nobody else in the company could approve is decided by Selvara platform staff: SOD_MATRIX sections 4 and 23, CONTROLS ACC-06; schema version 52): adds the read-only `platform_reset_requests()`, for platform super admins, and `platform_reset_decide(approval, approve, reason)`, for an elevated one who does not belong to the company; the application role alone may call them. No table, no data and no existing function changes. Run it after 0051, on `selvara-staging` first, then on `selvara-production`, **before** deploying the code that needs schema 52 (the server refuses an older database: `SCHEMA_OUTDATED`). Safe to run twice, and while the previous release is live. To check, this read-only query returns `52`, `true`, `true` and `false` (the application may call both functions, a signed-in browser may not):

  ```sql
  select (select max(version) from public.schema_version) as version, has_function_privilege('selvara_app', 'public.platform_reset_requests()', 'execute') as list_ok, has_function_privilege('selvara_app', 'public.platform_reset_decide(uuid, boolean, text)', 'execute') as decide_ok, has_function_privilege('authenticated', 'public.platform_reset_decide(uuid, boolean, text)', 'execute') as open_to_browsers;
  ```
- [`supabase/migrations/0053_incident_records.sql`](../../supabase/migrations/0053_incident_records.sql) (the records of the Incidents module: SOD_MATRIX section 41, CONTROLS DATA-15 and DATA-21, DATA_RETENTION; schema version 53): adds the retention kind `incidents` (84 months from the end of an incident, never less than 60; a draft until privacy or legal confirms it), lets the daily purge delete ended incidents with their timeline and notices when the company's period is over, and adds a trigger on `ws_records` that keeps the timeline and the breach decisions as they were written. It replaces `valid_retention()`, `retention_defaults()` and `retention_purge()` and adds `incident_ended_ms()`. No table and no data changes. Run it after 0052, on `selvara-staging` first, then on `selvara-production`, **before** deploying the code that needs schema 53 (the server refuses an older database: `SCHEMA_OUTDATED`). Safe to run twice, and while the previous release is live. If 0016, 0017, 0026 or 0049 is ever run again, run 0053 again after it. To check, this read-only query returns `53`, `1`, `84/60`, `true` and `false` (the trigger is on, the period is known, the purge includes incidents, and the application may not call the purge's helper itself); before 0053 it stops with an error that `incident_ended_ms` does not exist:

  ```sql
  select (select max(version) from public.schema_version) as version, (select count(*) from pg_trigger where tgname = 'ws_records_incident_log' and tgenabled = 'O') as trigger_on, (select months || '/' || floor from public.retention_defaults() where kind = 'incidents') as retention, position('incident-notice' in pg_get_functiondef(to_regprocedure('public.retention_purge(boolean)'))) > 0 as purge_ok, has_function_privilege('selvara_app', 'public.incident_ended_ms(jsonb, bigint)', 'execute') as open_to_app;
  ```

All are safe to run again. **Run them in the project whose reference matches `SUPABASE_URL` in Vercel** (the reference is in the dashboard address, `supabase.com/dashboard/project/<ref>`): running them in the other project is the most common setup mistake. To check, `select max(version) from public.schema_version;` returns the number of the newest migration above (52 for v0.9.0, 53 for the release after it).

Supabase may warn that a script contains destructive operations: the `drop ... if exists` lines only remove the script's own triggers and policies to recreate them. No data is deleted.

The script:
- creates the tables;
- turns row level security on with no policies, so only the service key can read or write;
- makes the audit log append-only.

## 3. Auth settings (you, per project)

| Where | Setting |
|---|---|
| Authentication → Sign In / Providers → Email | Email provider **on**; **Confirm email on** (unconfirmed users cannot sign in: Selvara confirms a person when a company admin approves the request to join); **Allow new users to sign up off** (Selvara creates users itself); **Email OTP expiration 900 seconds** (a password reset link works for 15 minutes; Selvara enforces the same limit itself) |
| Authentication → Multi-Factor | **TOTP (App Authenticator) enabled**. Leave phone off (no SMS factors). |
| Authentication → URL Configuration | Site URL: your Vercel URL for that environment. Redirect URLs: add `<site>/login`, and `<site>/sso/callback` for SAML single sign-on (SSO phase S2). |
| Authentication → Sign In / Providers → SAML 2.0 (Pro plan; for SAML single sign-on, SSO phase S2) | **Enabled.** Selvara registers each company's identity provider itself with the service key (no other key or token). Leave "Allow IdP-initiated sign-in" as Supabase sets it: Selvara accepts only sign-ins it started. |
| Authentication → Policies (passwords) | Minimum length **12**. Leaked-password protection is **Pro only**; until then Selvara's own common-password check applies. Switch it on before go-live (section 6): it is the breached-password check of CONTROLS AUTH-11 (GAP-075). |
| Authentication → Emails | Built-in email for now. **Limits:** it delivers only to members of your Supabase organisation, at 2 emails per hour. So password-reset emails to real users will not arrive. This is fine for staging; production needs your own SMTP provider (Authentication → SMTP Settings). |

## 4. Vercel environment variables (you)

Set these in Vercel → Project → Settings → Environment Variables. Use the **staging** project's values for Preview and the **production** project's values for Production.

| Name | Value | Secret |
|---|---|---|
| `SUPABASE_URL` | Project URL | no |
| `SUPABASE_ANON_KEY` | anon public key | treat as private |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key | **yes** |
| `SITE_URL` | the deployment's address, for example `https://selvara.example.com` (its origin is checked on every write, and it is the passkey relying party) | no |
| `SERVER_SECRET` | 48 random bytes, for example from `openssl rand -base64 48` (encrypts sign-in tickets) | **yes** |
| `MATCH_KEY_SECRET` | 48 random bytes, as above. Keys the alias match of requests to join (EDGE-20); set it once and keep it, because changing it forgets earlier rejections. Without it a key derived from `SERVER_SECRET` is used | recommended |
| `CRON_SECRET` | 48 random bytes, as above. The bearer token Vercel Cron sends to `/api/cron/purge` (the retention purge job, EDGE-19) and `/api/cron/tick` (the scheduler, migration 0036; daily at 04:07 UTC on the Vercel Hobby plan, EX-11). Without it neither runs, and `GET /api/system/jobs` answers 503. Vercel Cron runs on production deployments only: on staging, call the route yourself with the token (for example once a day) to collect reports |

**System environment variables:** keep them exposed to the deployments (Vercel, Project Settings, Environment Variables). The server reads `VERCEL_ENV` to know that it is production; without it a day without a signed audit checkpoint is not reported (section 4j).

Without all five, and from v0.1.8 also `DATABASE_URL` and `DATABASE_CA_CERT` (section 4b), `/api` answers 503 and the public demonstration is unaffected.

Also set Vercel → Settings → Functions → **Function Region** to **Frankfurt (fra1)**, next to the database (EU processing, low latency). Check: the `x-vercel-id` response header contains `fra1`.

### 4b. Database connection (you, per project; required from v0.1.8)

From v0.1.8 the API needs this too: a person's company and role come from their membership, which the server reads as `selvara_app`, a role that row level security binds to the signed-in person's company. Without `DATABASE_URL` the whole API answers 503.

1. **Give the role a login.** Create a long random password on your own machine with `openssl rand -hex 32` (hex, because `+`, `/` and `=` from base64 break the connection string). In SQL Editor → New query, run `alter role selvara_app with login password 'PASTE-YOUR-HEX-PASSWORD-HERE';` with your password between the quotes (no angle brackets), then clear the query (replace it with `select 1;` and run that) and delete it if it was saved, so the password is not kept there.
2. **Connection string.** Supabase → **Connect** → **Transaction pooler** (port 6543). Copy it exactly as shown (the host looks like `aws-0-eu-central-1.pooler.supabase.com`), then change two things and nothing else: the user from `postgres.<ref>` to **`selvara_app.<ref>`** (keep the dot and your ref), and `[YOUR-PASSWORD]` to your password, without the brackets. Do not add `sslmode`; the server always verifies TLS. Never use the `postgres` user here: it bypasses row level security.
3. **CA certificate.** Project Settings → **Database** → **SSL Configuration** → **Download certificate**. Open the file and copy its whole text (from `-----BEGIN CERTIFICATE-----` to `-----END CERTIFICATE-----`).
4. In Vercel, for the matching environment:

| Name | Value | Secret |
|---|---|---|
| `DATABASE_URL` | the connection string from step 2 | **yes** |
| `DATABASE_CA_CERT` | the certificate text from step 3 (public, but keep it with the URL) | no |

5. Deploy (re-run the Production job), then check: `curl https://<site>/api/system/ready` answers `{"ready":true}`.

### 4c. Switch the app to live data (API mode; you, per environment, from v0.1.9)

The site is built by GitHub Actions, not by Vercel, so a `NEXT_PUBLIC_API_MODE` variable in Vercel has **no effect**. The switch is a GitHub environment variable:

1. Check first: 4b works (`/api/system/ready` answers `{"ready":true}`), your company exists (5b), and you can sign in through the API.
2. GitHub → **Settings** → **Environments** → `production` → **Environment variables** → **Add variable**: name `API_MODE`, value `http`.
3. Deploy: push the next release tag, or re-run the **Production** job of the latest release (the build runs again with the new value).

What changes: the sign-in page uses your real account (no demo accounts), and only modules with a server API are shown (decision D4). Since v0.2.0 every workspace module has one, so each role sees all the modules its role allows, as in the demonstration; **Your account** is there for everyone. Platform staff get the Admin Console (Customers & Usage, Billing, Elevated Access for super admins, and the Audit Logs (Admin Console)). To go back to the demonstration, set `API_MODE` to `mock` (or delete it) and deploy again.

### 4d. File storage: the `evidence` bucket (you, per project; required from v0.2.0)

One **private** Supabase Storage bucket holds every file Selvara stores: evidence attachments, Trust Center documents, questionnaire knowledge-base documents and files that vendors upload in the vendor portal. Only the server reaches it, with the service key it already has. Nothing in it is public, and since phase 1b (WS2) nothing in it is ever linked to: Selvara's server reads a file and serves it itself, for viewing or as a download, after the same checks as the record it belongs to, and records each view and download in the company's audit log (CONTROLS DATA-10).

**Step 1. Open Storage in the right project.** Sign in to the Supabase dashboard and open the project whose reference matches `SUPABASE_URL` in Vercel for this environment (the reference is in the address, `supabase.com/dashboard/project/<ref>`). In the left menu choose **Storage**.

**Step 2. Create the bucket.** Choose **New bucket** and fill in:

| Field | Value |
|---|---|
| Name | `evidence` (lower case; you can choose another name, but then use the same name in step 4) |
| Public bucket | **Off**. Never turn it on: a public bucket serves every company's files to anyone with the path |
| Restrict file size (under additional configuration) | On, `4` MB. Selvara refuses larger files first; this is a second check |
| Allowed MIME types (under additional configuration) | On, and paste the list below |

```text
application/pdf, application/msword, application/vnd.openxmlformats-officedocument.wordprocessingml.document, application/vnd.oasis.opendocument.text, text/plain, application/vnd.ms-excel, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.oasis.opendocument.spreadsheet, text/csv, application/vnd.ms-powerpoint, application/vnd.openxmlformats-officedocument.presentationml.presentation, application/vnd.oasis.opendocument.presentation, message/rfc822, application/vnd.ms-outlook, image/png, image/jpeg, application/json
```

This is the list Selvara itself stores (since the phase 1a upload checks, WS5; `front-end/src/lib/uploadPolicy.ts`): documents `.pdf`, `.doc`, `.docx`, `.odt`, `.txt`; spreadsheets `.xls`, `.xlsx`, `.ods`, `.csv`; presentations `.ppt`, `.pptx`, `.odp`; email `.eml`, `.msg`; and pictures `.png`, `.jpg`/`.jpeg` (evidence only). `application/json` stays on the list only for the server's own daily signed audit checkpoints under `platform/` (section 4j); people cannot upload `.json` (the upload check refuses it before it reaches the bucket). `text/markdown` is no longer stored: remove it from an existing bucket. Selvara checks each file's name and content (and, when a scanner is set up, scans it, section 4k) before storing it. Choose **Save** (or **Create bucket**). **An existing bucket:** update its allowed MIME types to this list **before** deploying the release with the phase 1a upload checks, otherwise uploads of the new types fail with "mime type ... is not supported".

**Step 3. Leave the policies empty.** In Storage, **Policies**, the `evidence` bucket must have **no** policies for the `anon` or `authenticated` roles. The browser never talks to Storage directly; the server uses the service role, which does not need a policy. If the dashboard offers a policy template, decline it.

**Step 4. Tell Selvara the bucket's name.** In Vercel, open the project, then **Settings**, **Environment Variables**, **Add**:

| Name | Value | Environments | Sensitive |
|---|---|---|---|
| `EVIDENCE_BUCKET` | `evidence` | Production (and Preview with the staging project's own bucket) | no, it is not a secret |

**Step 5. Redeploy.** Variables apply to new deployments only. In GitHub, **Actions**, open the latest **Release** run and choose **Re-run jobs**, then **Re-run all jobs** (the Production job waits for its reviewer if the environment has one). You can set several variables first and redeploy once.

**Step 6. Check it.** Sign in as a company admin or an employee who can add evidence. In **Evidence**, open an item, attach a small PDF, then download it.
- The file appears with its name and size, and the download starts.
- In Supabase Storage the `evidence` bucket shows a folder named after the company's id, and inside it a folder named after the evidence item.
- In the workspace **Audit log** you see the upload and the download.

**If it does not work**

| What you see | Fix |
|---|---|
| "File storage is not configured yet" | `EVIDENCE_BUCKET` is not set for this environment, or the deployment predates it: set it and redeploy |
| 500, and the Vercel log line `api.error` with step `storage.upload` and "Bucket not found" | The bucket name differs from `EVIDENCE_BUCKET` (names are case-sensitive), or the bucket is in the other project |
| `storage.upload` with "mime type ... is not supported" or "exceeded the maximum allowed size" | The bucket's allowed MIME types or size limit are narrower than the list above: correct them in the bucket's settings |
| `storage.upload` with 403 or "new row violates row-level security policy" | `SUPABASE_SERVICE_ROLE_KEY` holds the publishable key instead of the secret one |
| `storage.sign` when downloading | The file was removed from the bucket by hand. Do not delete files in the dashboard; delete evidence in Selvara (it needs a second admin's approval) |

**Where files are kept.** Each path starts with the company's id, so one company's files never share a folder with another's:
- `<company>/<evidence id>/<random id>.<ext>`: evidence attachments;
- `<company>/TRUST/<random id>.<ext>`: Trust Center documents;
- `<company>/KB/<random id>.<ext>`: questionnaire knowledge-base documents;
- `<company>/vendor-q/<questionnaire>/<question>-<random>.<ext>`: vendor portal uploads;
- `platform/audit-checkpoints/<YYYY-MM-DD>.json`: the platform's signed audit checkpoints (section 4j). No company path starts with `platform/`, and Selvara never serves it through a file route (company files are read only under the company's own folder) or removes anything under it. Do not delete these files.

Deleting evidence (after the second admin's approval) deletes its files and keeps a tombstone with each file's name and SHA-256. Until the bucket is set up, everything else in Selvara works; only attaching files says it is not configured.

### 4e. AI (you, per project; production programme group 6; optional)

The AI Assistant and agents call Claude from the server. Without a key, every company's AI stays unavailable and the screens say so; nothing else changes.

1. Create an API key in the Anthropic Console for your organisation (a workspace for Selvara is a good idea, with a spend limit).
2. Vercel → the project → **Settings** → **Environment Variables**: name `ANTHROPIC_API_KEY`, the key as the value, **Sensitive**, for the environment of this project. Never put it in the repository or a browser variable (`NEXT_PUBLIC_...`).
3. Optional: `SELVARA_AI_MODEL` to use another Claude model than `claude-opus-5-5`.
4. Redeploy. AI stays off for each company until one of its admins asks to turn it on and a second admin approves (AI Assistant → Settings).

Anthropic does not train models on API requests under its commercial terms. Check that your agreement with Anthropic and your own privacy notice cover sending company records to it before turning AI on for real customers.

### 4f. Integrations (you, per project; production programme group 7; optional, per provider)

Each connector needs credentials that Selvara's operator creates once in the provider and stores as **Sensitive** Vercel variables. A connector without them says "not set up" in Integrations; the others work. Companies never enter passwords or tokens: they install, consent or create a role on their side and enter identifiers.

| Connector | Create (in the provider) | Vercel variables |
|---|---|---|
| GitHub | A public GitHub App (installable by other organisations). Permissions, all read-only: Administration, Metadata, Dependabot alerts, Secret scanning alerts (repository); Administration, Members (organisation). No webhook. Callback URL `<SITE_URL>/ws/integrations/callback`. Generate a private key and a client secret. | `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (the PEM, newlines as `\n`), `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` |
| AWS | In Selvara's own AWS account, a principal whose only permission is `sts:AssumeRole` on `arn:aws:iam::*:role/*` with the condition that the role trusts it. Companies create a role trusting it with the external id Selvara shows, and attach `SecurityAudit`. | `AWS_INTEGRATION_ACCESS_KEY_ID`, `AWS_INTEGRATION_SECRET_ACCESS_KEY`, `AWS_INTEGRATION_PRINCIPAL_ARN` |
| Microsoft Entra ID | A multi-tenant app registration with application permissions `User.Read.All`, `AuditLog.Read.All`, `RoleManagement.Read.Directory`, `Application.Read.All`, `Policy.Read.All`, a client secret, and the web redirect URI `<SITE_URL>/ws/integrations/callback` (for the sign-in that proves a tenant, and after admin consent). Client secrets expire: renew before they do. | `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` |
| Google Workspace | A service account in a Google Cloud project (Admin SDK API enabled), with a key. Companies authorise its client id for domain-wide delegation with the two read-only scopes Selvara shows. Also an OAuth client (web application, scopes `openid email`, redirect URI `<SITE_URL>/ws/integrations/callback`) for the sign-in that proves the domain. | `GOOGLE_SA_EMAIL`, `GOOGLE_SA_PRIVATE_KEY`, `GOOGLE_SA_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` |
| Okta | Nothing: each company creates a service app in its own Okta with the public key Selvara generates for it. | none |

GitHub, Entra ID and Google trust one Selvara app for every customer, so a company proves its organisation with a sign-in by one of its people: Selvara takes the installation, tenant or domain from the provider's answer, and one provider tenant can be connected to one Selvara company at a time. Verify each permission list against the provider's current documentation before use. Rotating `SERVER_SECRET` makes sealed values unreadable (Okta keys, webhook secrets): reconnect Okta and re-add webhooks after a rotation.

### 4g. Card payments with Stripe (you, per project; production programme group 8a; optional)

Without these, billing works as an internal ledger and invoices are paid by bank transfer (a super admin marks them paid). With them, company admins can pay open invoices on Stripe's hosted page, and super admins can create payment links. No card data reaches Selvara.

1. In the Stripe dashboard (test mode first, in the staging project), create a **restricted key** with write access to Checkout Sessions and Refunds only (or use the secret key). Add it to Vercel as `STRIPE_SECRET_KEY` (**Sensitive**). A `_test_` key gives test mode; a `_live_` key, live mode.
2. Developers, Webhooks, **Add endpoint**: URL `<SITE_URL>/api/billing/stripe/webhook`, events `checkout.session.completed`. Copy its signing secret into Vercel as `STRIPE_WEBHOOK_SECRET` (**Sensitive**).
3. Redeploy. The Admin Console's Billing shows "Card payments: Test mode" (or Live), and the method "Card (Stripe)" can be chosen for an account.

Payments are recorded only from the webhook: its signature is checked on the raw body, each event is processed once, an event from the other mode (test or live) is refused, and a payment whose currency does not match the invoice is logged and not counted. Keep test and live keys in separate projects.

### 4h. Email (you, per project; production programme group 8b; optional)

Without these, Selvara sends no email. Links are shown to the person who creates them, the vendor portal stays closed, and the public Trust Center is read-only. With them, invitations, join outcomes, MFA reset notices, invoices, vendor questionnaires and Trust Center decisions and updates are emailed.

1. Choose **Resend** or **Postmark**. Verify a sending domain there with its SPF, DKIM and DMARC records, for example `mail.<your domain>`.
2. Add these to Vercel:
   - `MAIL_PROVIDER`: `resend` or `postmark`.
   - `MAIL_API_KEY`: the provider's API key, or the Postmark server token. Mark it **Sensitive**.
   - `MAIL_FROM`: for example `Selvara <no-reply@mail.<your domain>>`.
3. Redeploy. Invite a test person in Team & Rules: the screen says "Invitation emailed".
4. Password reset emails are sent by Supabase Auth, not by Selvara. In Supabase, Authentication, SMTP settings, enter the same provider's SMTP details so reset emails reach real users.

The provider becomes a sub-processor (record it in RoPA PA-16). Messages carry a title and a link only.

Optional, from v0.2.5: `SUPPORT_INBOX_EMAIL` (not a secret) is the address told when a company asks Selvara support a question in the Help centre. The email names the company, the question's reference and subject, and links to the Admin Console support inbox; the question itself is not included. Without it, staff see new questions in the inbox only. The person who asked is told by email when support answers, whenever email is set up.

Optional: `SUPPORT_CONTACT_EMAIL` (not a secret; it works without email set up) is the address the sign-in page shows to someone who lost their authenticator and recovery codes and has no company admin to ask. Everybody sees the same text, whether or not an account exists. Publish a mailbox that support staff read, and start each request as described in the MFA Resets guide (docs/guides/workflows/admin-mfa.md, section 4). Without it, or with a value that is not an email address, the page says to use the contact in the company's agreement with Selvara.

### 4h-R. Email with Resend: the chosen set-up (owner, pending)

**Status (2026-11-25):** Resend is the chosen provider (owner decision). **Blocked until the company domain is bought**; nothing below is configured yet. Until it is, Selvara sends no email (section 4h). Do the steps in order.

**1. Resend: sending domain**
1. Resend → Domains → Add Domain. Use a subdomain such as `mail.<your-domain>` (keeps Selvara's sending reputation apart from normal company mail). Pick the region nearest the users.
2. At the DNS provider, add the records Resend shows: MX and TXT (SPF) on `send.mail.<your-domain>`, TXT (DKIM) on `resend._domainkey.mail.<your-domain>`. If the domain has no DMARC record yet, add TXT on `_dmarc.<your-domain>`: `v=DMARC1; p=none; rua=mailto:<a mailbox you read>`; move to `p=quarantine` once mail flows cleanly.
3. Verify DNS Records; wait for **Verified**.

**2. Resend: three API keys**, each with permission **Sending access** restricted to that one domain, so each can be revoked alone:

| Key name | Used by |
|---|---|
| `selvara-production` | Vercel `MAIL_API_KEY`, Production |
| `selvara-staging` | Vercel `MAIL_API_KEY`, Preview (staging) |
| `selvara-supabase-smtp` | Supabase custom SMTP, both projects |

A key is shown once: paste it straight into Vercel or Supabase, never into chat, a commit, an issue or a file.

**3. Vercel → Project → Settings → Environment Variables**

| Name | Value | Environments | Sensitive |
|---|---|---|---|
| `MAIL_PROVIDER` | `resend` | Production, Preview | no |
| `MAIL_API_KEY` | `selvara-production` key | Production only | **yes** |
| `MAIL_API_KEY` | `selvara-staging` key | Preview only | **yes** |
| `MAIL_FROM` | `Selvara <no-reply@mail.<your-domain>>` (must be on the verified domain) | Production, Preview | no |
| `SUPPORT_INBOX_EMAIL` (optional) | address told about new Help centre questions | Production | no |
| `SUPPORT_CONTACT_EMAIL` (optional) | address shown on the sign-in page to people who cannot pass the second step | Production | no |

**4. Supabase → Authentication → Emails → SMTP Settings → Enable custom SMTP** (production project and `selvara-staging`). Password-reset emails come from Supabase, not from Selvara's API.
Host `smtp.resend.com`, port `465`, username `resend`, password the `selvara-supabase-smtp` key, sender `no-reply@mail.<your-domain>`, sender name `Selvara`.

**5. Take effect and test.** Vercel variables apply to new deployments only; do not use Vercel's Redeploy button (it deploys outside the gates).
1. Staging first: move `staging` forward or run Deploy staging (Actions). On the live preview, invite a test person in Team & Rules with a mailbox you own: the screen says "Invitation emailed" and the mail arrives from the `MAIL_FROM` address. Try "Forgot password" for the Supabase path.
2. Production picks the variables up with the next signed release tag.

**6. Records.** Resend becomes a sub-processor: replace the placeholder "email delivery provider" recipient in RoPA PA-16 (`front-end/src/data/platform.json`) with Resend, its region and transfer basis, for review by the compliance or privacy lead. Note which key is used where (names only, never values).

### 4i. Live staging preview (you, once; optional)

The `staging` branch deploys a **demo** preview always, and a **live** preview (the production build on the real server) once this is set up. The live preview uses the **staging** Supabase project from section 1, never production, and holds synthetic data only.

1. Run sections 2, 3, 4b, 4d (and 4h for email, in sandbox or test mode) against the `selvara-staging` project.
2. Vercel → Project → Settings → Environment Variables: give every variable from sections 4 and 4b to 4h the **staging** project's values, with only **Preview** ticked. Set `SITE_URL` to the live preview's address, `https://` plus `STAGING_ALIAS`; that origin is checked on every write and is the passkey relying party. Preview values reach every preview deployment of the project. Give the demo its own Vercel project with no variables (docs/security/PIPELINE.md, step 2a), so it never runs beside these credentials; the demonstration build also keeps its server API off whatever variables it is given (control PIPE-10).
3. GitHub → Settings → Environments → `staging` → Variables: `STAGING_ALIAS` (the hostname, assigned to the Vercel project as a domain). Then GitHub → Settings → Secrets and variables → Actions → **Variables** tab → **Repository variables**: `STAGING_LIVE_ENABLED` = `true`. It must be a repository variable: the live job checks it before entering the `staging` environment, so a value stored on the environment is never seen and the job stays skipped.
4. Move the staging branch (docs/security/PIPELINE.md, "Staging branch and previews") and open the live preview: sign in with a staging account from section 5.

Run each new migration on staging **before** production, then test the release on the live preview before tagging it.

### 4j. Signed audit checkpoint (you, per project; required in production from v0.7.0; migration 0023)

**From v0.7.0 production needs it:** a day without a signed checkpoint is a failed job ("Signed audit checkpoint"), and an earlier checkpoint that cannot be verified, because its public key is not listed, fails the job "Audit chain check". `GET /api/system/jobs` then answers 503, and every platform super admin is told after each daily run. Staging reports neither.

Once a day the purge job (`/api/cron/purge`) signs the head of every audit log chain (the platform's and each company's) and keeps the signed checkpoint outside the database: in the bucket from 4d at `platform/audit-checkpoints/<day>.json` and, when set, by email. A checkpoint shows later whether any audit log was rewritten up to the heads it names, even by someone who controls the database (CONTROLS LOG-05). The signing key must never be in the database, the repository, a ticket or a chat. Do this **separately for staging and production**, each with its own key pair.

**Step 1. Run migration 0023** (section 2) in the project, staging first.

**Step 2. Make a key pair** on your own computer, in an empty folder outside any repository (OpenSSL 1.1.1 or later):

```bash
openssl genpkey -algorithm ed25519 -out checkpoint-production.key       # the private key (secret)
openssl pkey -in checkpoint-production.key -pubout -out checkpoint-production.pub   # the public key (not secret)
openssl pkey -pubin -in checkpoint-production.pub -outform DER | openssl dgst -sha256  # the key id is the first 16 hex characters
```

For staging, the same with `checkpoint-staging.*`. Never reuse one pair in both environments.

**Step 3. Set the variables in Vercel** (Settings, Environment Variables), the whole file contents including the `-----BEGIN`/`-----END` lines:

| Name | Value | Environments | Sensitive |
|---|---|---|---|
| `AUDIT_CHECKPOINT_SIGNING_KEY` | contents of `checkpoint-production.key` (staging: `checkpoint-staging.key`) | Production only (staging's in Preview only) | **yes** |
| `AUDIT_CHECKPOINT_PUBLIC_KEYS` | contents of `checkpoint-production.pub`; after a rotation, the new public key followed by the old ones | Production (staging's in Preview) | no |
| `AUDIT_CHECKPOINT_EMAIL` (optional) | a mailbox the platform owner controls and the Vercel and Supabase administrators cannot empty, with long retention | Production (staging's in Preview) | no |

The email copy needs the mail settings (4h). Then **destroy the private key file** (`shred -u checkpoint-production.key`, or delete it securely): it is only needed in Vercel. Keep the `.pub` file and the key id with your own records, outside Selvara, so a checkpoint can be checked independently.

**Step 4. Redeploy**, as in 4d step 5.

**Step 5. Check it.** After the next run of the purge job (production: Vercel Cron, daily; staging: call `/api/cron/purge` yourself with the `CRON_SECRET` bearer token), open Admin Console, **Audit Logs**, **Checkpoints**: the signing key shows its key id (the same as in step 2), it is listed among the verification keys, and today's checkpoint is there. Download it and use **Verify a checkpoint**: every chain is reported intact. The platform log shows `platform.audit.checkpoint`. In production, the day's `system.job.run` entry (04:07 UTC) also contains `audit-checkpoint 1`; `audit-checkpoint 0` means that the server does not see `VERCEL_ENV` (section 4). A company admin can check the company's own line under Settings, Audit Logs, Chain integrity.

**Rotation** (yearly, when someone who could read the key leaves, or at once on any suspicion): make a new pair (step 2), put the new public key **in front of** the old one in `AUDIT_CHECKPOINT_PUBLIC_KEYS`, replace `AUDIT_CHECKPOINT_SIGNING_KEY`, redeploy, and destroy the new private key file. Keep the old public key listed for as long as you keep its checkpoints; after a suspected leak, treat checkpoints signed by the old key after the suspected time as unproven.

**If it does not work**

| What you see | Fix |
|---|---|
| The Vercel log line `audit.checkpoint.skipped`, "AUDIT_CHECKPOINT_SIGNING_KEY is not set" | Set the variable for this environment and redeploy. The purge still runs and readiness stays green, but in production the job "Signed audit checkpoint" fails every day and `GET /api/system/jobs` answers 503 |
| `audit.checkpoint.skipped`, "is not an Ed25519 private key" | The value is not the whole `.key` file, or the key is not Ed25519: paste the file again, including both marker lines |
| `audit.checkpoint.key_not_listed` | The signing key's public key is missing from `AUDIT_CHECKPOINT_PUBLIC_KEYS`: add it; the checkpoints already made verify once it is there. Until then the job "Audit chain check" fails in production |
| "the storage bucket is not configured" | Set up the bucket (4d). Until then the checkpoint job fails in production as above |
| Verify says "names a signing key this server does not know" | The checkpoint is from the other environment, or its public key was removed from the list |

### 4k. Malware scanner (you, per project; required before go-live)

Selvara checks every uploaded file's name and content itself (macros, scripts, embedded files, encryption, files that are not what their extension says; CONTROLS DATA-09). Recognising known malware needs a signature scanner, which you host: Selvara sends each upload to it before storing the file. Without one, uploads still work but are stored as **Not scanned**, each upload logs `upload.scan.skipped`, and `GET /api/system/ready` answers `"scanner": "not configured"` (it stays `"ready": true`). **A production deployment that holds customer data must have a scanner** (section 6).

**What Selvara expects (the contract).** One HTTPS endpoint:

| | |
|---|---|
| Request | `POST <SCANNER_URL>/scan`, header `Authorization: Bearer <SCANNER_API_KEY>`, header `Content-Type: application/octet-stream`, body: the file's bytes (at most 4 MB) |
| Answer | `200` with JSON `{ "clean": true }` or `{ "clean": false, "signature": "<name of what was found>" }`; optionally `"engine": "<name and version>"` (recorded on the stored file) |
| Failure | Any other status, any other body, a network error or no answer within `SCANNER_TIMEOUT_MS` (20 seconds by default): the upload is **refused** ("The file could not be scanned; try again later"), never stored unscanned |

**Reference setup (one option; no credentials here).** A small container next to ClamAV:
1. Run ClamAV's daemon (`clamd`) with `freshclam` updating its signatures at least hourly, on a host or container service you control in the EU (for example a small VM or a managed container in Frankfurt, near the Vercel functions). Do not expose `clamd`'s own port (3310) to the internet.
2. In front of it, a minimal HTTP service (any language) that: accepts only `POST /scan` over HTTPS (TLS from your load balancer or a reverse proxy); compares the bearer token with its configured key in constant time and answers 401 otherwise; refuses bodies over 5 MB; streams the body to `clamd` with `INSTREAM`; answers `{ "clean": true }` for `OK`, `{ "clean": false, "signature": "<name>" }` for `FOUND`, and a 5xx for anything else (including `clamd` errors and size limits); logs no file content.
3. Keep the wrapper's key in its own secret store; give it to Vercel as `SCANNER_API_KEY`. Rotate it by setting a second key in the wrapper, updating Vercel, redeploying, then removing the old key.
4. Allow it enough capacity for your upload rate (each upload waits for its scan; Vercel functions stop after 60 seconds).

**Set it in Vercel** (Production, and Preview with a staging scanner), then redeploy:

| Name | Value | Secret |
|---|---|---|
| `SCANNER_URL` | the base address, for example `https://scanner.example.com` (Selvara calls `<SCANNER_URL>/scan`; https only) | no |
| `SCANNER_API_KEY` | the wrapper's bearer token | **yes** |
| `SCANNER_TIMEOUT_MS` | optional, 1000 to 55000; default 20000 | no |

**Check it.** `GET /api/system/ready` answers `"scanner": "configured"` (`"misconfigured"` means the URL is not https or the key is missing: every upload is refused until you fix it). Upload a small PDF to an evidence item: the audit log entry `evidence.attachment.added` ends with `malware scan: Clean`. Upload a text file whose content is the EICAR test string: Selvara refuses it ("This file was flagged by the malware scanner"); Selvara also refuses that string itself, with or without a scanner. Team & Rules, **Uploads**, shows "Every upload is scanned".

### 4l. Evidence request reminders every hour (owner, later; WS4, decision D9)

Evidence requests remind their assignee before the due date and tell the requester and the control owner once the due date has passed. The job is `/api/cron/reminders` (GET or POST with `Authorization: Bearer <CRON_SECRET>`; safe to run every hour: each reminder and overdue notice is sent once). **Nothing to do now:** until it is scheduled, the daily purge job (`/api/cron/purge`) runs the same reminders once a day, and every time someone opens the requests the status is brought up to date, so nothing shows a stale status. Reminders may then arrive up to a day late.

**The scheduler now runs them (migration 0036).** `front-end/vercel.json` calls `/api/cron/tick` every hour (owner-approved change, 2026-12-18), and the tick runs the evidence request reminders with the other scheduled jobs (ROLE_JOURNEYS_REVIEW.md section 13.4). `/api/cron/reminders` stays for a scheduler outside Vercel. **Hourly Vercel cron jobs need a paid Vercel plan**: on a plan that allows only daily jobs, the deploy is refused; change the tick's schedule to `7 4 * * *` (once a day, in the daily jobs' hour) until the plan is upgraded. The approval reminders then come once a day instead of at half and nine tenths of a request's window. **Current setting (2026-12-22): `7 4 * * *`**, because the account is on the Hobby plan (exception EX-11 in `docs/security/EXCEPTIONS.md`); set it back to `7 * * * *` after upgrading.

No other setting: the tick uses the same `CRON_SECRET` as the purge job. On staging (Vercel Cron runs on production only), call `/api/cron/tick` yourself with the token to try it. Migrations `0027_notice_feed.sql`, `0036_scheduler.sql`, `0047_closure_hold_scheduler_run.sql` and `0048_audit_chain_daily_check.sql` must be applied.

**When the daily check finds a broken audit chain** (BP-032): the job `audit-chain-check` fails on every run, `GET /api/system/jobs` answers 503, and Platform Security lists the chain with the entry number. Investigate with that number and the signed checkpoints, and repair the chain, for example by restoring the entry from a backup. Then an elevated super admin chooses **Record repair** with a reason and a ticket, and a second one approves it within 24 hours. The next daily run verifies the whole chain again: one that still has the altered or missing entry is recorded as broken again. **If the entry cannot be restored,** the job stays failed until the platform's owner decides how to treat it. That decision has not been made, and Selvara has no way to accept a loss ([OPEN-ACTIONS.md](../security/OPEN-ACTIONS.md), action 17). Restoring the database from a backup can leave a chain shorter than the entry verified last: it is then reported in the same way.

**Watch it (BP-011).** Point an outside monitor at `GET /api/system/jobs` (no sign-in): 200 `ok`, or 503 `late` (the daily jobs last completed 26 hours ago or more), `failed` (a failed job, no time for every company, or a run that was stopped before it finished) or `never run`. Such a run is also told to every active platform super admin, in the app and, when the email service is set up, by email; Platform Security lists the failed jobs and how many companies were left.

**One time limit per run.** A run stops starting work after 45 seconds (the function stops at 60). The next run, in any hour, starts with the companies left and runs the daily jobs they still miss; an audit chain check that had no time or did not finish is done before anything else for the companies. Jobs work in units of up to 250 that are kept one by one, and go on while there is time. A run that is stopped before it finishes is `failed` from 2 minutes after it began; the next run, in any hour, goes on after the company or job it was at, does that one last, and counts as failed too, so that it is seen. The super admins are told when that next run starts. After a daily run was cut short or stopped, the monitor answers `failed` until the next daily run, also when an hourly run has caught up in between (DECISIONS.md P7).

**Emails from scheduled jobs.** An email the provider refuses makes the job fail and is tried again by later runs, 3 times in all. One over the limit of 10 an hour to an address, or without a configured provider, waits for a later run and is **not** a failed job. So the monitor does not show that `MAIL_*` is missing: check the mail settings (4h) yourself.

## 5. First accounts (you, per project)

Requests to join need a company admin to approve them, so create the first admin by hand (5a), then their company (5b).

**In every SQL statement in this guide, replace the example values with your own, keep the single quotes, and type no angle brackets `< >`.** Whatever is between the quotes is stored exactly as typed: a name typed as `<Sam>` is shown as `<Sam>`. (From v0.1.10 the join form refuses names with `<`, `>`, braces or double quotes.)

1. In Authentication → Users → Add user, add the person with **Auto Confirm** on and a strong temporary password.
2. Copy their user id (it looks like `3f2c9a1e-…`), then in SQL Editor run, with your own values:

```sql
insert into public.profiles (id, email, person, status, requested_ms)
values ('3f2c9a1e-0000-4000-8000-000000000000', 'sam.admin@yourcompany.example', 'Sam Admin', 'Active', (extract(epoch from now()) * 1000)::bigint);
```

Type the email exactly as Supabase shows it under Authentication → Users, in lower case: sign-in needs the profile's email to match the login's email. (Before 0005 the profile also had a `role` column; it is not used any more and 0005 removes it.)

**A platform super admin** is a separate account from any company admin, with its own email address (platform staff can never be a member of a company). Create it as above, then also run, with the same user id:

```sql
insert into public.platform_staff (user_id, role, created_ms)
values ('3f2c9a1e-0000-4000-8000-000000000000', 'super', (extract(epoch from now()) * 1000)::bigint);
```

Their first sign-in asks them to add a passkey. Everyone else adds an authenticator app at their first sign-in. From v0.1.11 a platform super admin lands on the Admin Console (Customers & Usage, Elevated Access, Audit Logs (Admin Console)). Creating, suspending or reactivating a company needs a **second** platform super admin to approve, so create two (each with their own email, passkey and `platform_staff` row). Until then, create companies with `bootstrap_company` (5b). A `support` row instead of `super` gives a read-only Admin Console account.

**To correct a name** that was stored wrongly: `update public.profiles set person = 'Sam Admin' where email = 'sam.admin@yourcompany.example';` and reload the page.

### 5b. The first company (you, once per company, from v0.1.8)

From v0.1.8 a person works inside a company, with the role their membership there gives them, and someone with no active membership cannot sign in. Create the company and make its first admin in one step (it fails safely if the code is taken, the email has no active profile, or the person is platform staff):

```sql
select public.bootstrap_company('acme-eu', 'Acme Europe Ltd', 'sam.admin@yourcompany.example');
```

- **Company code**: 3 to 40 lower-case letters, digits and hyphens, for example `acme-eu`. People type it when they ask to join, so the admin shares it with their colleagues. It is not a secret, but the join form answers the same whether or not a code exists.
- **Admin email**: the email of an active profile from 5a.

Check: `select t.ref, t.name, m.role, m.status from public.memberships m join public.tenants t on t.id = m.tenant_id;` shows the admin as `admin`, `Active`. Do this **before** deploying v0.1.8 to that environment, or the admin cannot sign in.

### 5c. A second company admin (you, once, from v0.1.10)

Granting or inviting an admin or owner needs a second admin's approval, so a company with one admin cannot add a second one through the app. Once that person is an active member (they joined, or accepted an invitation, as a Member), make them an admin in SQL Editor:

```sql
select public.add_company_admin('acme-eu', 'second.admin@yourcompany.example');
```

It refuses a person who is not an active member of that company and platform staff, and writes `member.role.changed` to the company's audit log as "Platform owner". From then on the two admins approve each other's privileged changes in Team & Rules → Requests.

## Troubleshooting

Check the API with `curl -i -X POST https://<site>/api/auth/challenge -H "Origin: https://<site>" -H "Content-Type: application/json" -d '{}'` (the origin must equal `SITE_URL`). A 200 with a `seed` means the server reaches Supabase.

| Answer | Meaning |
|---|---|
| 503 | A variable from section 4 is missing for this environment, or the deployment predates it (variables apply to new deployments only). |
| 403 "Cross-site request refused." | The `Origin` differs from `SITE_URL`. |
| 500 | Supabase refused or failed. Open Vercel → Project → **Logs**, filter for `api.error`. Each line names the route, the failing `step` (for example `db.kv` or `auth.create-user`), Supabase's `code` and `status`, and the `requestId` that matches the response's `x-vercel-id` header. It never contains keys, tokens, request bodies or email addresses. |

Common codes in that line:

| Code or message | Fix |
|---|---|
| `42P01` relation does not exist, or `PGRST205` table not in the schema cache | Run the migrations in this project (section 2). If they already ran, run `notify pgrst, 'reload schema';`. |
| `42501` permission denied | Run `0002_service_role_grants.sql`; check that `SUPABASE_SERVICE_ROLE_KEY` holds the secret key, not the publishable one. |
| status 401, "Invalid API key" | A key is from the other project, truncated, or swapped between the two variables. |
| "fetch failed" with no code | `SUPABASE_URL` is wrong (it must be `https://<ref>.supabase.co`), or the project is paused. |

Database connection (`GET /api/system/ready`):

| Answer | Meaning |
|---|---|
| 503 "The server is not configured." | From v0.1.8: `DATABASE_URL` is missing, or `DATABASE_CA_CERT` is missing for a remote database |
| 503 "The database is not ready." | See the `api.error` line and the table below |

| `api.error` step and code | Fix |
|---|---|
| `db.connect` · `EINVAL` or `ENOTFOUND` | The host in `DATABASE_URL` is wrong: copy it exactly from **Connect** → **Transaction pooler** |
| `db.connect` · `28P01` for user `"postgres"` | The user part is still `postgres.<ref>`: change it to `selvara_app.<ref>` |
| `db.connect` · `28P01` for user `"selvara_app"` | The password differs from the one set with `alter role selvara_app ... password`: set it again |
| `db.connect` · `XX000` "Tenant or user not found" | The user is not `selvara_app.<ref>` with this project's ref |
| `db.connect` · `SELF_SIGNED_CERT_IN_CHAIN` or `UNABLE_TO_GET_ISSUER_CERT` | `DATABASE_CA_CERT` is not this project's full certificate text |
| `db.schema` · `SCHEMA_OUTDATED` | Run the missing migrations in this project |

Sign-in says "email or password is incorrect" for an account you know is right: open Vercel → **Logs** and search for `auth.sign-in.refused`. The line gives the reason and Supabase Auth's code, never the email address:

| `reason` · `code` | Fix |
|---|---|
| `no-profile` | The person exists in Supabase Auth but has no Selvara profile: run the profile step of the test-account guide (section 5) for this project |
| `auth-refused` · `invalid_credentials` | The password is not the one set in **Authentication → Users** for this project. Reset it there (staging), then sign in again |
| `auth-refused` · `email_not_confirmed` | The user was created without **Auto Confirm User**: open the user in **Authentication → Users** and confirm the email |
| `auth-refused` · status 401 "Invalid API key" | `SUPABASE_ANON_KEY` is from the other project or truncated |

Each refused sign-in counts as a failure, so after three the page runs a short **Quick check** (proof of work) by itself before the next try. To clear the counters on **staging** while testing, run `delete from public.kv where ns in ('ip', 'lock', 'ipblocks', 'challenge');` in the staging SQL editor. Never in production: there the counters are the protection.

Sign-in answers 409 "not an active member of any company": run section 5b for this person's company, or approve their request to join.

Sign-in answers 409 "Access to this company's workspace is paused": the company is suspended or closing. A platform super admin reactivates it, or cancels the closure, in Customers & Usage; the person never reads which of the two it is.

## 6. Before real customer data

| Item | Why |
|---|---|
| **Pro plan for production** | The Free plan has no backups, pauses after 7 days without activity, and has no leaked-password protection. A regulated customer will ask about backups and availability. |
| **Leaked-password protection on (before go-live)** | On the Pro plan, **Authentication → Policies (passwords)**: switch on leaked-password protection in the production project (and staging, to test it). Until it is on, breached passwords are not refused: Selvara checks only its common-password list (CONTROLS AUTH-11, gap report GAP-075). Once it is on, Supabase refuses a breached password when Selvara sets it, and Selvara tells the person: a reset or a change says why at once, a request to join or an invitation by email. Test it on staging: change a password to one that is in breach data but not on Selvara's own common-password list, and check the message. If Supabase cannot reach the breach service it lets the password through by default (Supabase Auth's source). Record the date it was switched on in the release notes, then mark GAP-075 fixed. |
| **Your own SMTP** (Resend, Postmark, Amazon SES or Microsoft 365) | Built-in email reaches only your Supabase team, at 2 emails per hour. |
| **Data processing agreement and security report** | Sign Supabase's DPA. Supabase's SOC 2 report is offered on higher plans, so check which plan you need for your vendor-risk file. |
| **File storage, email and a production reviewer** | The `evidence` bucket (4d) holds every uploaded file; email (4h) is needed for password resets to reach real users; a required reviewer on the GitHub `production` environment makes each production deploy wait for approval. |
| **Signed audit checkpoint** | The checkpoint signing key and public keys (4j), so the audit logs are protected against a rewrite inside the database. Without them no checkpoint is made, and in production the daily jobs report a failure (from v0.7.0). |
| **Malware scanner (required before go-live)** | `SCANNER_URL` and `SCANNER_API_KEY` set for production (4k), and `GET /api/system/ready` answering `"scanner": "configured"`. Without it uploads are stored unscanned (CONTROLS DATA-09). Also check the bucket's allowed MIME types match the list in 4d. |
| **Human security review** | Review `front-end/src/server` and the migrations before go-live: all generated code, configuration and security controls need technical, security and management review. |

## What I need from you

You don't need to send anything secret. Tell me when you have:

1. created both projects and run the SQL;
2. set the variables from sections 4 and 4b in Vercel for Preview (staging);
3. created one company admin in staging.

I can then help you test the staging `/api` end to end (sign-in, authenticator, reset, join approval) without using any keys myself.
