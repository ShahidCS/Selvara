-- Where a membership came from, SSO phase S4 (SCIM Users; docs/architecture/SSO_SCIM_PLAN.md sections 4.7 and 5; schema version 41). Run after
-- 0040, in each project (staging first), BEFORE deploying the code that needs schema 41 (the server refuses an older database:
-- SCHEMA_OUTDATED). Safe to run more than once, and while the previous release is live: it adds one nullable column the previous release
-- never reads.
--
--   * memberships.source: 'invite', 'join', 'scim' or 'jit' (single sign-on, phase S3); null for memberships from before this migration and
--     for the first admin of a company. The server writes 'scim' when the company's identity provider adds or restores a member through
--     SCIM (/api/scim/v2), always with the Member role (`employee`): SCIM never grants a privileged role.
--   * The SCIM tokens, the link between an identity provider's user and the Selvara person, and the changes held for an admin's review live in
--     the company's workspace records (ws_records, 0008), under its row level security.
--
-- Who may do what (unchanged): memberships are written by the server through the application role, within the company (0003).

insert into public.schema_version (version, name, applied_ms) values (41, '0041_membership_source', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.memberships add column if not exists source text;
alter table public.memberships drop constraint if exists memberships_source_check;
alter table public.memberships add constraint memberships_source_check check (source is null or source in ('invite', 'join', 'scim', 'jit'));

notify pgrst, 'reload schema';
