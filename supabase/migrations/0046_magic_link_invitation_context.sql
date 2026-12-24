-- Sign-in links by email and the invitation page's context (CONTROLS AUTH-30 and AUTH-31; schema version 46). Run after 0045, in each project
-- (staging first), BEFORE deploying the code that needs schema 46 (the server refuses an older database: SCHEMA_OUTDATED). Safe to run more
-- than once, and while the previous release is live: it widens one check constraint and adds one read-only function.
--
--   * sessions.auth_method gains 'magic': the session's person proved who they are first with a single-use link sent to their own email
--     address (then their authenticator code or passkey, as after a password). The link's token is never stored here or anywhere in this
--     database in the clear: the server keeps only its SHA-256 hash, for 15 minutes, in the key-value store (kv), and removes it when used.
--   * invitation_context(token hash): what the invitation page shows the holder of a valid link before they accept: the company's name, the
--     role, who invited them and when the invitation expires. It never returns the invited email address (typing it stays part of
--     accepting), an id, or anything about another invitation. Pending invitations of active companies only, as invitation_by_token (0005).

insert into public.schema_version (version, name, applied_ms) values (46, '0046_magic_link_invitation_context', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.sessions drop constraint if exists sessions_auth_method_check;
alter table public.sessions add constraint sessions_auth_method_check check (auth_method is null or auth_method in ('password', 'sso', 'magic'));

create or replace function public.invitation_context(token_sha256 text) returns table (company text, role text, invited_by text, expires_ms bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  select t.name, i.role, coalesce(p.person, ''), i.expires_ms
  from public.invitations i join public.tenants t on t.id = i.tenant_id left join public.profiles p on p.id = i.invited_by
  where i.token_hash = token_sha256 and i.status = 'Pending' and t.status = 'Active'
$$;

revoke all on function public.invitation_context(text) from public, anon, authenticated, service_role;
grant execute on function public.invitation_context(text) to selvara_app;

notify pgrst, 'reload schema';
