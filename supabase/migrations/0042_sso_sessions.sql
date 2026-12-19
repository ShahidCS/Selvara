-- Single sign-on sessions, SSO phase S2b (OIDC first; docs/architecture/SSO_SCIM_PLAN.md sections 4.2 to 4.4 and 5; schema version 42). Run
-- after 0041, in each project (staging first), BEFORE deploying the code that needs schema 42 (the server refuses an older database:
-- SCHEMA_OUTDATED). Safe to run more than once, and while the previous release is live: it adds two nullable columns and one function the
-- previous release never uses.
--
--   * sessions.auth_method: how the session's person proved who they are first: 'password' or 'sso' (the second step, an authenticator
--     code or a passkey, is the same for both unless the company trusts its identity provider's MFA). Null for sessions from before this
--     migration. Shown to the person in Your account, and read by enforcement (phase S3).
--   * sessions.sso_connection: the company's connection a single sign-on session came through. Disabling the connection ends those sessions.
--   * sso_tenant_of_domain(p_domain): the company whose Verified domain this is (null when none), for the sign-in page, which has no company yet.
--     It reveals only the company's id to the server, never another column, and only for a Verified domain (0040 keeps one per domain).
--   * The connections (issuer, client id, the client secret sealed with the server's key) and the links between an identity provider's
--     subject and a Selvara person live in the company's workspace records (ws_records, 0008), under its row level security.
--
-- Who may do what (unchanged): sessions are written by the server only (0001); the function is executable by the server's role only.

insert into public.schema_version (version, name, applied_ms) values (42, '0042_sso_sessions', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.sessions add column if not exists auth_method text;
alter table public.sessions drop constraint if exists sessions_auth_method_check;
alter table public.sessions add constraint sessions_auth_method_check check (auth_method is null or auth_method in ('password', 'sso'));
alter table public.sessions add column if not exists sso_connection text;
create index if not exists sessions_sso_connection on public.sessions (sso_connection) where sso_connection is not null and revoked_ms is null;

-- The parameter is not called "name": in a SQL function a column of that name (tenants.name) would take its place.
drop function if exists public.sso_tenant_of_domain(text);
create or replace function public.sso_tenant_of_domain(p_domain text) returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select d.tenant_id from public.company_domains d join public.tenants t on t.id = d.tenant_id
  where d.domain = lower(btrim(p_domain)) and d.status = 'Verified' and t.status = 'Active' limit 1
$$;
revoke all on function public.sso_tenant_of_domain(text) from public, anon, authenticated;
grant execute on function public.sso_tenant_of_domain(text) to selvara_app;

notify pgrst, 'reload schema';
