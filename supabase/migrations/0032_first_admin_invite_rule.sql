-- GAP-078 follow-up, owner decision (2026-12-06): only an open ADMIN invitation stops Invite first admin. Run after 0031, in each project
-- (staging first), BEFORE deploying the code that needs schema 32 (the server refuses an older database: SCHEMA_OUTDATED). Safe to run more
-- than once, and while the previous release is live: that release reads platform_companies() by column name, so the added last column changes
-- nothing for it, and it never calls the new function. Run the file as a whole (docs/guides/SUPABASE.md section 2), so the function is
-- dropped and created again in one transaction and no caller finds it missing.
--
-- Before, the server refused to ask for a new first admin while the company had ANY open invitation (platform_companies().pending_invites),
-- so a company with no admin and an open employee invitation waited up to 72 hours for nothing. platform_reinvite_first_admin (0031), which
-- applies the approved request, already refused only for a live pending admin invitation or a live pending invitation for the same address
-- ('pending-invite'). The server now asks the same, when the request is made and when it is approved:
--   - platform_companies() also returns pending_admin_invites: the company's admin invitations still open by the database's clock. Every
--     earlier column (same names, types and order), the platform staff check, the order, the limit and the grants are as in 0006. A new column
--     changes the function's result type, which create or replace cannot do, so it is dropped first (nothing in the database depends on it).
--   - platform_reinvite_open_invite(company, address) answers which open invitation stops a new first admin for that address: 'admin-invite'
--     (a live pending admin invitation, for any address), 'address-invite' (a live pending invitation of another role for that address), or
--     null. It is 0031's 'pending-invite' rule split in two, so the server can say which. An elevated platform super admin only. Platform staff
--     still never read a company's invitations (0005's row level security): it answers for one address in one company, no more than
--     0031's 'pending-invite' already tells the approver.
-- platform_reinvite_first_admin is unchanged: 'not-active', 'has-admin' and 'pending-invite' are checked again when the request is approved.

insert into public.schema_version (version, name, applied_ms) values (32, '0032_first_admin_invite_rule', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- Companies as platform staff see them (0006): no member names, only counts; and now the open admin invitations.
drop function if exists public.platform_companies();
create or replace function public.platform_companies()
returns table (id uuid, ref text, name text, status text, created_ms bigint, members bigint, admins bigint, pending_invites bigint, pending_admin_invites bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.app_platform_role() is null then raise exception 'platform staff only' using errcode = '42501'; end if;
  return query
    select t.id, t.ref, t.name, t.status, t.created_ms,
      (select count(*) from public.memberships m where m.tenant_id = t.id and m.status = 'Active'),
      (select count(*) from public.memberships m where m.tenant_id = t.id and m.status = 'Active' and m.role = 'admin'),
      (select count(*) from public.invitations i where i.tenant_id = t.id and i.status = 'Pending' and i.expires_ms > public.app_now_ms()),
      (select count(*) from public.invitations i where i.tenant_id = t.id and i.status = 'Pending' and i.expires_ms > public.app_now_ms() and i.role = 'admin')
    from public.tenants t order by t.name, t.ref limit 1000;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- Which open invitation stops a new first admin for this address (0031's 'pending-invite', split in two), by the database's clock.
create or replace function public.platform_reinvite_open_invite(company uuid, address text) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare e text := lower(btrim(address)); ms bigint := public.app_now_ms();
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if exists (select 1 from public.invitations i where i.tenant_id = company and i.status = 'Pending' and i.expires_ms > ms and i.role = 'admin') then
    return 'admin-invite'; end if;
  if exists (select 1 from public.invitations i where i.tenant_id = company and i.status = 'Pending' and i.expires_ms > ms and i.email = e) then
    return 'address-invite'; end if;
  return null;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- Grants, as 0006 gives platform_companies(). Only the application role runs these; the Data API roles and the service role never do.
revoke all on function public.platform_companies(), public.platform_reinvite_open_invite(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_companies(), public.platform_reinvite_open_invite(uuid, text) to selvara_app;

notify pgrst, 'reload schema';
