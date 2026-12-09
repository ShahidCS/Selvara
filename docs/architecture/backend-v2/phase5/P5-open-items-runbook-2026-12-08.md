# Phase 5 open items: runbook for an open-network environment

Date: 8 December 2026. Owner: product owner. Status: DRAFT working document.

This runbook lists every item still open after OD-26 to OD-30 (see `../decisions-log.md` and the "Results recorded 2026-12-08" table in `../assumptions-log.md`). The design session could not reach the vendor documentation hosts, so these checks are meant to be run somewhere with open network access, and the results brought back here.

**Revised 8 December 2026, after the first results (DRAFT results from a desk review):**
- B3: added explicit Deny statements, cross-tenant decrypt and data-key tests, and a run with a broad IAM policy.
- B3 and B4: the role is now assumed in eu-central-1.
- B5: the SQL now creates each object as `ks_owner`, stops on the first error, and checks ownership. The first version could pass while the function still ran as the master user.
- B6: added the Custom Access Token Hook path, the custody warning for a self-held key, and tests for every Storage operation.
- B7: added the audit-log search tip and the pgaudit wrapper test.

It has five parts:

1. **Part A:** re-read the vendor pages (reading only, no accounts).
2. **Part B:** spikes, which use throwaway test accounts and **cost a little money**.
3. **Part C:** facts to read once the project is created.
4. **Part D:** the DU-06 vendor comparison for Frankfurt.
5. **Part E:** questions only the owner can ask (sales, quotes).

Part F is the template for sending the results back.

## Rules for whoever runs this

- **Synthetic data only.** Use test tenant keys such as `t1` and `t2`, a file such as `hello.txt` and an address such as `test-user@example.com`. Never use real customer, employee or company data.
- **No secrets in the results.** Never paste these into the results: keys, tokens, passwords, JWT secrets, service-role keys, account numbers, ARNs with account ids, Supabase project refs, IP addresses or email addresses. Replace them with `<redacted>`.
- **Throwaway accounts and projects.** Use a test AWS account, or a sandbox account in the organisation, and a new Supabase project used only for this test. Do not use staging or production.
- **Region:** Frankfurt for everything (AWS `eu-central-1`; Supabase region "Central EU (Frankfurt)").
- **"Verified" means tested.** Mark an item **Verified** only if you ran the test and saw the result. A page you read is **Confirmed (read on <date>)**. Anything else is **Partly confirmed** or **Not confirmed**.
- **Tear everything down** at the end (see the teardown section at the bottom). Note the cost.
- The results are working evidence for the design authority. They are not a vendor commitment or legal advice.

Estimated effort: about 1 hour for Part A, 3 to 5 hours for Part B, and 1 to 2 hours for Part D. Estimated spend for Part B: under USD 10. The RDS instance and the Supabase compute add-on are the main costs, so delete them the same day.

---

## Part A: re-read vendor pages (no accounts needed)

Each finding below came from a search-result extract (**S**) or a third-party source (**3P**). For each one, open the vendor's own page, check the fact, and record the result with the URL and the date you read it. If a URL has moved, use the vendor's current page on the same topic and record the new URL.

| # | Item | Fact to check (as recorded now) | Where to read |
|---|---|---|---|
| A1 | VC-01 | Supabase Queues (pgmq) is Public Alpha. Cron (pg_cron) is Beta, with at most 8 concurrent jobs, each up to 10 minutes. Are any Queues limits published? | supabase.com/docs/guides/queues; supabase.com/docs/guides/cron |
| A2 | VC-04 | Storage bucket **object versioning**: does it exist, can it be turned off per bucket, and how are noncurrent versions deleted? Max upload sizes: Free 50 MB, Pro and Team 500 GB | supabase.com/docs/guides/storage (uploads and buckets pages) |
| A3 | VC-05 | Is Postgres 17 the default for new hosted projects, and is 15 still offered? | supabase.com/changelog; supabase.com/docs/guides/platform/upgrading |
| A4 | VC-06 | SAML SSO on Pro and Team (50 SSO users included, then USD 0.015 each)? Custom OIDC providers? Passkeys still Beta? WebAuthn as an MFA factor? | supabase.com/pricing; supabase.com/docs/guides/auth/enterprise-sso; supabase.com/docs/guides/auth/auth-mfa |
| A5 | VC-07 | Stripe supported countries: are the US, the UK and the UAE listed? Is Pakistan absent? | stripe.com/global |
| A6 | VC-08 | Supabase Pro USD 25 and Team USD 599, each with a USD 10 compute credit. Compute Micro about 10, Small 15, Medium 60, Large 111 USD a month. PITR for 7/14/28 days at USD 100/200/400 a month. **Does PITR require Small compute or larger?** | supabase.com/pricing; supabase.com/docs/guides/platform/backups; supabase.com/docs/guides/platform/compute-add-ons |
| A7 | VC-08 | Vercel Pro USD 20 a month with 1 deploying seat and a USD 20 usage credit; extra seats USD 20 | vercel.com/pricing |
| A8 | VC-08 | AWS KMS USD 1 a month per key (each multi-Region replica too) and USD 0.03 per 10,000 symmetric requests, in eu-central-1 | aws.amazon.com/kms/pricing |
| A9 | VC-10 | Vercel OIDC federation to AWS (`AssumeRoleWithWebIdentity`). Function duration on Pro: default 300 s, maximum 800 s | vercel.com/docs/oidc/aws; vercel.com/docs/functions (limits) |
| A10 | VC-12 | ISO/IEC 27005:2022 clause numbers (from ISO's online preview) | iso.org/obp (27005:2022 preview) |
| A11 | VC-13 | Vercel SLA: Enterprise only at 99.99%? Is there **no** SLA on Pro? | vercel.com/legal (SLA page) |
| A12 | VC-22 | S3 Object Lock compliance mode is available in eu-central-1 | docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html |
| A13 | VC-22 | Does AWS have a managed RFC 3161 timestamping action (`CreateTimeStamp` or similar)? Which service, which Regions, and is it GA? | AWS Service Authorization Reference (search for "CreateTimeStamp"); AWS What's New |
| A14 | VC-22 | Supabase bills shared-pooler traffic as egress: 250 GB uncached plus 250 GB cached included on Pro and Team; USD 0.09 / 0.03 per GB over | supabase.com/docs/guides/platform/manage-your-usage/egress |
| A15 | VC-23 | Can a KMS **key policy** use `kms:EncryptionContext:<key>` with the policy variable `${aws:PrincipalTag/<tag>}` as its value? | docs.aws.amazon.com/kms/latest/developerguide/conditions-kms.html; IAM docs on policy variables |
| A16 | VC-24 | Do CloudTrail KMS events include `requestParameters.encryptionContext` and the assumed-role session name? Do session tags appear only on the AssumeRole event? | docs.aws.amazon.com/kms/latest/developerguide/logging-using-cloudtrail.html |
| A17 | VC-25 | RDS for PostgreSQL in eu-central-1: is PG 17 available? SECURITY DEFINER and custom schemas under `rds_superuser`? | docs.aws.amazon.com/AmazonRDS (PostgreSQL versions; master user privileges) |
| A18 | VC-26 | S3 lifecycle expiry is asynchronous, with no completion bound | docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-expire-general-considerations.html |
| A19 | VC-30 | OWASP ASVS 5.0.0 release date, and whether 4.0.3 is still published | owasp.org/www-project-application-security-verification-standard; github.com/OWASP/ASVS releases |
| A20 | VC-33 | Let's Encrypt ended OCSP (responders off 6 August 2025). Which CA issues Vercel certificates, and does that CA still run OCSP? | letsencrypt.org/2024/12/05/ending-ocsp (and later posts); check a Vercel-hosted site's certificate issuer |
| A21 | VC-34 | Vercel overwrites `x-forwarded-for`; `x-real-ip` and `x-vercel-forwarded-for` carry the same value | vercel.com/docs/headers/request-headers |
| A22 | DU-06 | Amazon SES in eu-central-1: what "Global Shared Delivery" is, whether it is on by default, and **how to opt out** | docs.aws.amazon.com/ses (search "Global Shared Delivery"); AWS What's New |
| A23 | VC-11 | Paddle, Lemon Squeezy and 2Checkout seller-country lists: is Pakistan an eligible seller country? | Each vendor's help centre "supported countries" page |

---

## Part B: spikes (throwaway accounts, small cost)

Run these in a test AWS account and a new Supabase project used only for this test, both in Frankfurt. Record what happened, not what should have happened. Paste command output only after redacting account ids, ARNs, project refs and IPs.

### B1. VC-22: S3 Object Lock compliance mode in eu-central-1

**Warning:** in compliance mode, nobody can delete a locked object version before its retention date, including the root user. Use **1 day** of retention and one tiny file. The bucket cannot be deleted until the next day.

```bash
B=selvara-spike-ol-$RANDOM
aws s3api create-bucket --bucket "$B" --region eu-central-1 \
  --create-bucket-configuration LocationConstraint=eu-central-1 \
  --object-lock-enabled-for-bucket
aws s3api put-object-lock-configuration --bucket "$B" --region eu-central-1 \
  --object-lock-configuration '{"ObjectLockEnabled":"Enabled","Rule":{"DefaultRetention":{"Mode":"COMPLIANCE","Days":1}}}'
echo "synthetic test" > hello.txt
aws s3api put-object --bucket "$B" --key hello.txt --body hello.txt --region eu-central-1
aws s3api get-object-retention --bucket "$B" --key hello.txt --region eu-central-1
```

Then try to delete the version. It **should be refused** (AccessDenied):

```bash
V=$(aws s3api list-object-versions --bucket "$B" --region eu-central-1 --query 'Versions[0].VersionId' --output text)
aws s3api delete-object --bucket "$B" --key hello.txt --version-id "$V" --region eu-central-1
```

Record:
- Did bucket creation with Object Lock succeed in eu-central-1?
- Was the retention mode COMPLIANCE?
- Was the delete refused, and with what error?
- The next day: was the delete allowed after the retention date?

### B2. VC-22: AWS-managed RFC 3161 timestamping

Only if Part A, row A13 found a real API. Request one timestamp token for the SHA-256 of `hello.txt`, then check it with `openssl ts -verify` against the issuing chain. If there is no such API, record "No AWS-managed TSA". The design then keeps two external TSAs (ADR-013).

### B3. VC-23: session tags in a KMS key-policy condition

Goal: one KMS key whose key policy lets a role encrypt **only** when the encryption context's `tkey` equals the caller's session tag `tkey`.

1. Create an IAM role `spike-kms-caller` that your test user can assume, with `sts:TagSession` allowed in its trust policy.
2. Create a symmetric KMS key in eu-central-1. Add this statement to its key policy, keeping the default root statement so you cannot lock yourself out. Replace `<ACCOUNT>` locally and **do not paste it back**.

An Allow with a condition is not enough on its own. While the default root statement is kept, any IAM policy that grants KMS use goes around the condition. So the policy also needs two explicit **Deny** statements: one for a context that differs from the tag, and one for a session with no tag.

```json
{
  "Sid": "TenantBoundUse",
  "Effect": "Allow",
  "Principal": {"AWS": "arn:aws:iam::<ACCOUNT>:role/spike-kms-caller"},
  "Action": ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey"],
  "Resource": "*",
  "Condition": {
    "StringEquals": {"kms:EncryptionContext:tkey": "${aws:PrincipalTag/tkey}"}
  }
},
{
  "Sid": "DenyOtherTenantContext",
  "Effect": "Deny",
  "Principal": {"AWS": "arn:aws:iam::<ACCOUNT>:role/spike-kms-caller"},
  "Action": ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey",
             "kms:GenerateDataKeyWithoutPlaintext", "kms:ReEncrypt*"],
  "Resource": "*",
  "Condition": {"StringNotEquals": {"kms:EncryptionContext:tkey": "${aws:PrincipalTag/tkey}"}}
},
{
  "Sid": "DenyUntaggedSession",
  "Effect": "Deny",
  "Principal": {"AWS": "arn:aws:iam::<ACCOUNT>:role/spike-kms-caller"},
  "Action": ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey",
             "kms:GenerateDataKeyWithoutPlaintext", "kms:ReEncrypt*"],
  "Resource": "*",
  "Condition": {"Null": {"aws:PrincipalTag/tkey": "true"}}
}
```

3. Run the test twice:
   - **Run 1:** the role's identity policy grants **no** KMS actions, so only the key policy decides.
   - **Run 2:** give the role an identity policy that allows `kms:*` on the key. This shows that the Deny statements still hold when an IAM policy is too broad.
4. Assume the role with the session tag `tkey=t1` and the session name `t1-spike`, **in eu-central-1** so that the STS event is logged where B4 searches. Do the same for `t2` with the session name `t2-spike`.

```bash
aws sts assume-role --region eu-central-1 --role-arn <ROLE_ARN> --role-session-name t1-spike \
  --tags Key=tkey,Value=t1 > creds-t1.json   # export the three values from creds-t1.json
aws kms encrypt --key-id <KEY_ID> --plaintext fileb://hello.txt \
  --encryption-context tkey=t1 --region eu-central-1 --query CiphertextBlob --output text > ct-t1.b64
aws kms encrypt --key-id <KEY_ID> --plaintext fileb://hello.txt \
  --encryption-context tkey=t2 --region eu-central-1   # expect AccessDeniedException
aws kms generate-data-key --key-id <KEY_ID> --key-spec AES_256 \
  --encryption-context tkey=t1 --region eu-central-1 --query KeyId   # expect success
aws kms generate-data-key --key-id <KEY_ID> --key-spec AES_256 \
  --encryption-context tkey=t2 --region eu-central-1 --query KeyId   # expect AccessDeniedException
```

5. Cross-tenant decrypt:
   - As the **t2** session, make a ciphertext `ct-t2.b64` with context `tkey=t2` (expect success).
   - Still as t2, decrypt `ct-t1.b64` with context `tkey=t1` (expect AccessDeniedException). Then decrypt it with context `tkey=t2` (expect a failure, because the context does not match).
   - As the **t1** session, decrypt `ct-t1.b64` with context `tkey=t1` (expect success).
6. Repeat the encrypt call with an untagged session of the same role. Expected: denied.

Record:
- Every call in both runs: allowed or denied, with the error code.
- If any cross-tenant call is allowed, the policy variable did not work as a key-policy condition. Record that: the fallback is per-tenant grants.
- Which **other** principals the key policy lets use the key. These Deny statements cover only this role.

**Design questions this spike does not answer** (record them as open):
- Whoever sets the `tkey` session tag is the real trust boundary. Who may call `AssumeRole` with that tag, and how is the value derived?
- With Vercel OIDC, a per-tenant tag probably needs a second `AssumeRole` (role chaining), and a chained session lasts at most one hour. Add this path to the spike if Vercel will call KMS directly.

### B4. VC-24: what CloudTrail records for those KMS calls

About 5 to 15 minutes after B3:

```bash
aws cloudtrail lookup-events --region eu-central-1 \
  --lookup-attributes AttributeKey=EventSource,AttributeValue=kms.amazonaws.com \
  --max-results 20 > kms-events.json
aws cloudtrail lookup-events --region eu-central-1 \
  --lookup-attributes AttributeKey=EventName,AttributeValue=AssumeRole \
  --max-results 5 > assume-events.json
```

B3 assumed the role in eu-central-1, so its AssumeRole events are logged in that Region. For an STS call made without `--region`, look in us-east-1 instead.

For the Encrypt events, record whether each of these is present: `requestParameters.encryptionContext`, the session name `t1-spike` in `userIdentity.arn`, any session-tag field, and `errorCode` on the denied call. For the AssumeRole event, record whether the `tkey` tag appears in `requestParameters`. Paste **field names and redacted values only**.

### B5. VC-25: the `ks` pattern on RDS for PostgreSQL

Create the smallest RDS PostgreSQL instance (PG 17 if offered, otherwise the newest version) in eu-central-1, with no public access if you can reach it another way. Otherwise allow only your IP and remove it afterwards. Connect as the master user with `psql -v ON_ERROR_STOP=1`, so that the first failing statement stops the script instead of letting the checks pass on a half-built schema.

The master user is not a superuser. On Postgres 16 and later, it cannot hand an object to `ks_owner` with `alter ... owner to` unless it may `SET ROLE ks_owner`. So it grants itself that right for the duration of the setup, creates every object **as** `ks_owner`, and then drops the right again:

```sql
create role ks_owner nologin;
create role app_caller login password '<local only>';
grant ks_owner to current_user with inherit false, set true;
create schema ks authorization ks_owner;
set role ks_owner;
create table ks.wrapped_keys(tkey text primary key, wrapped bytea not null);
create function ks.get_wrapped(p_tkey text) returns bytea
  language sql security definer set search_path = ks, pg_temp
  as $$ select wrapped from ks.wrapped_keys where tkey = p_tkey $$;
revoke all on ks.wrapped_keys from public;
revoke all on function ks.get_wrapped(text) from public;
grant usage on schema ks to app_caller;
grant execute on function ks.get_wrapped(text) to app_caller;
insert into ks.wrapped_keys values ('t1', '\x00');
reset role;
revoke ks_owner from current_user;

-- both must show ks_owner; anything else fails the spike
select proowner::regrole from pg_proc where oid = 'ks.get_wrapped(text)'::regprocedure;
select tableowner from pg_tables where schemaname = 'ks';
```

Then connect as `app_caller` and run two queries:
- `select ks.get_wrapped('t1');` should **succeed**.
- `select * from ks.wrapped_keys;` should be **denied**.

Record:
- the Postgres version;
- whether every statement ran as the master user (note any that needed `rds_superuser` or failed);
- the two owner checks (**both must be `ks_owner`**);
- the two results as `app_caller`.

Design point to record: `get_wrapped` returns any tenant's wrapped key to any caller allowed to run it. Tenant separation then rests on KMS (B3), which is intended (ADR-002). In the real `ks` design, the function should still check its caller against the tenant.

### B6. VC-29: a custom JWT claim in Supabase Storage RLS

This uses the new Supabase project for this test. It is the only one that needs project keys: keep them on the machine and **never paste them back**.

1. Create a private bucket called `spike`.
2. Add a policy on `storage.objects`:

```sql
create policy spike_tkey_rw on storage.objects for all to authenticated
  using (bucket_id = 'spike' and (storage.foldername(name))[1] = auth.jwt() ->> 'tkey')
  with check (bucket_id = 'spike' and (storage.foldername(name))[1] = auth.jwt() ->> 'tkey');
```

3. Get a token carrying `tkey: "t1"` for the `authenticated` role. There are two ways, and the result decides between them:
   - **Path H (preferred): Custom Access Token Hook.** Add a hook that writes `tkey` into the tokens Supabase issues, taking it from a test table that maps the test user to `t1`. Sign in as `test-user@example.com` and use the session token. Nobody holds a signing key.
   - **Path K: a self-held signing key.** Use this only if the design needs per-request tenant tokens that the router mints. On a project using asymmetric signing keys, the private key cannot be extracted, so you would have to import a key of your own. Whoever holds that key can mint **any** claim or role, including `service_role`, so Path K needs a key custody decision before production. For the spike, mint a 5-minute token locally and discard the key afterwards.
4. With the t1 token, run every Storage operation against both tenants' paths. First upload `spike/t2/hello.txt` with an admin client so that the t2 path exists.

   | Operation | `spike/t1/...` | `spike/t2/...` |
   |---|---|---|
   | Upload | allowed | denied |
   | Download (read) | allowed | denied |
   | List the folder | lists t1 files | empty or denied |
   | Delete | allowed | denied |
   | Move or copy from t1 into t2 | n/a | denied |
   | Move or copy from t2 into t1 | denied | n/a |
   | Create a signed URL | allowed | denied |

5. Repeat with a token that has no `tkey`. Expected: everything denied.

Record:
- each call's HTTP status and error message;
- which path you used (H or K), and for K, which signing method (legacy shared secret or imported asymmetric key).

Do not record the key itself.

### B7. Optional: turn code findings into tested findings (same Supabase project)

- **VC-27 (account deletion):**
  1. Create user `test-user@example.com`, sign in once, and sign out.
  2. Count the rows for that user id in `auth.audit_log_entries` and in `auth.refresh_tokens`. For the audit log, match on `payload::text like '%<user id>%'`. The deletion entry's actor is the admin, so matching on the actor field misses it.
  3. Delete the user with the admin API, then count again.
  4. Record the counts before and after, and whether a new audit entry holding the email appeared.
- **VC-28 (pgaudit and `set_config`):**
  1. Run `alter role postgres set pgaudit.log = 'function';`, then reconnect.
  2. Run `select set_config('app.tkey','t1',true);` and `do $$ begin perform set_config('app.tkey','t1',true); end $$;`.
  3. Check the Postgres logs to see whether either call was logged. Record yes or no for each. A local Postgres 16 test found the plain `select` **not** logged, and the `DO` block logged **with its full text, including the value**.
  4. Then test the fix as designed (ADR-002 decision 4a): a non-catalog wrapper `app.set_tenant(p_tenant_id uuid)` that calls `set_config('app.tenant_id', p_tenant_id::text, true)` and writes a `raise log` line holding a hash of the tenant id and the transaction id, called with a bound parameter. Use a synthetic uuid. Record whether the wrapper call and the `raise log` line appear, and whether the plain tenant id appears anywhere in the log. Steps 1 to 3 use `app.tkey` only because the original finding was made with it; on cell connections the setting is `app.tenant_id`, and `app.tkey` is used only on the `ks` connection.
  5. Check the class list of ADR-002 decision 4a (e): run `alter role postgres set pgaudit.log = 'function, role, ddl, misc_set';`, reconnect, and run `show pgaudit.log;`. Record whether `misc_set` is accepted. If it is, run `set role postgres;` (a no-op change) and record whether the `SET ROLE` line appears in the log. If `misc_set` is refused, record the error text; the fallback is `misc`.
  6. Reset the setting afterwards.
- **VC-34 (client-IP header):** deploy a tiny test function on a free Vercel project that echoes `x-forwarded-for`, `x-real-ip` and `x-vercel-forwarded-for`. Call it once normally, and once with a forged `X-Forwarded-For: 203.0.113.7` header (a documentation address). Record whether the forged value got through. **Redact your own IP.**

---

## Part C: facts to read at project creation

Record these when the real (or test) Supabase project is created in Frankfurt:

| # | Item | What to record |
|---|---|---|
| C1 | VC-05 | `select version();` |
| C2 | VC-15 | Pool size and max client connections shown for the chosen compute size (Database settings, connection pooling) |
| C3 | VC-08 | Whether the PITR add-on can be turned on at Micro, or requires Small or larger (the add-ons page) |
| C4 | VC-04 | Whether the Storage settings offer bucket versioning, and its default |
| C5 | VC-32 | Any setting or doc statement on whether MFA TOTP secrets are encrypted at rest on hosted projects |

---

## Part D: DU-06 vendor comparison (Frankfurt)

OD-28 requires the monitoring and email vendors to be hosted in Frankfurt. Fill this in from each vendor's own pages. The candidates are starting points only; add or drop any.

**Email (transactional):** Amazon SES (eu-central-1), Mailgun (EU region), SendGrid (EU data residency), Brevo, Postmark.
**Monitoring and error tracking:** Sentry (EU region), Datadog (EU site), Grafana Cloud (EU region), Better Stack, AWS CloudWatch (eu-central-1).

Score each criterion 0 to 3 (0 = no or unknown, 3 = fully meets it). Record the page you read and the date for every "3".

| Criterion | Weight | Why it matters |
|---|---|---|
| Data **stored and processed** in Frankfurt (or Germany), stated in writing | 3 | OD-28 (hard requirement: a 0 rules the vendor out) |
| Sending or ingest does not leave the Region (for example SES Global Shared Delivery can be turned off) | 3 | Residency |
| DPA with SCCs and a published sub-processor list | 2 | GDPR Art. 28 |
| SOC 2 Type II or ISO 27001 report available | 2 | Vendor assurance |
| SSO and MFA for the vendor console; audit log of console actions | 2 | Access control |
| Data retention can be set (and deletion on request) | 2 | Retention design (2G) |
| PII scrubbing or field filtering before storage (monitoring) | 2 | No personal data in logs |
| Price at Selvara's V2-R0 volume (estimate: about 10,000 emails a month; about 5 GB a month of logs and errors) | 2 | OD-27 budget |
| Works from Vercel functions and AWS (API or SMTP; OTLP for monitoring) | 1 | Fit |
| Exit: export of data and configuration | 1 | Lock-in |

Result wanted: a filled table for each category, a recommended vendor for each, and the reason in two or three lines.

---

## Part E: owner asks (not tests)

| # | Item | Ask | Record |
|---|---|---|---|
| E1 | VC-11 | Paddle sales (and optionally Lemon Squeezy, 2Checkout): "Can a seller registered in Pakistan use you as merchant of record, selling to the UAE, UK, EU and US?" | The answer and its date, in writing |
| E2 | VC-07 | Stripe: confirm the account country to use (UAE, UK or US entity) and that card payments work for the planned markets | The entity and the answer |
| E3 | OD-27 | Quotes for an independent design reviewer and a pen test (scope: the V2-R0 surface) | Day rate, days, total |
| E4 | VC-13 | Vercel: is there any uptime commitment on Pro? | Yes or no, with the source |
| E5 | VC-32 | Supabase support: are MFA TOTP secrets encrypted at rest on hosted projects? | The answer |

---

## Teardown checklist

- [ ] KMS key: schedule deletion (7-day minimum waiting period).
- [ ] IAM role `spike-kms-caller`: deleted.
- [ ] RDS instance: deleted, with no final snapshot, and the security-group rule removed.
- [ ] S3 Object Lock bucket: after the retention date, delete the versions and then the bucket.
- [ ] Supabase project for this test: paused or deleted. Any keys minted are discarded.
- [ ] Vercel test project: deleted.
- [ ] Local files `creds.json`, `kms-events.json` and `assume-events.json`, and any key material: deleted.
- [ ] Total cost noted.

---

## Part F: results template (paste this back)

Copy this block, fill it in, and paste it into the session. Keep every value redacted as described under "Rules" above.

```markdown
# Results: P5 open items, run on <date>

Environment: <e.g. personal laptop, test AWS account, new Supabase project>, region Frankfurt
Run by: <role, not name>
Cost: USD <n>

## Part A
| # | Item | Result (Confirmed / Partly / False / Not found) | What the page says (one line) | URL | Read on |
|---|---|---|---|---|---|
| A1 | VC-01 | | | | |
...

## Part B
| # | Item | Result (Verified / Failed / Not run) | Observed (calls and outcomes, redacted) | Notes |
|---|---|---|---|---|
| B1 | VC-22 Object Lock | | | |
| B2 | VC-22 TSA | | | |
| B3 | VC-23 key policy | | t1: ; t2: ; no tag: | |
| B4 | VC-24 CloudTrail | | fields present: | |
| B5 | VC-25 ks on RDS | | version: ; fn call: ; table read: | |
| B6 | VC-29 Storage claim | | t1: ; t2: ; no claim: | |
| B7 | VC-27 / VC-28 / VC-34 | | | |

## Part C
| # | Item | Value |
|---|---|---|

## Part D
### Email: scored table, recommendation and reason
### Monitoring: scored table, recommendation and reason

## Part E
| # | Item | Answer | Source and date |
|---|---|---|---|

## Teardown
All items done: yes / no (which are pending)
```

Once the results are back, the design authority will:
- update the "Results recorded" table in `../assumptions-log.md`;
- record the DU-06 vendor choice as a decision;
- update `00-readiness-gate.md`;
- ask for the independent assessment to be re-run.
