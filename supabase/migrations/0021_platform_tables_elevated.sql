-- Companies and platform staff are written only with the elevation check (GAP-079, docs/rbac-gap-report.md). Run after 0020, in each
-- project (staging first). Safe to run more than once.
--
-- Until now the application role (selvara_app) could insert and update public.tenants and public.platform_staff whenever the platform flag
-- was set (0003's app_tenants and app_platform_staff), with no elevation: a support session, or a super admin's request without a live
-- elevation, could change a company's status or a staff role if a server bug wrote the table directly. 0006 says a server bug cannot skip
-- the elevation check; this makes it true for these two tables as well.
--   - public.tenants: restrictive policies (combined with AND with 0003's) let selvara_app insert or update a company only while
--     app_elevated_super() is true (an active platform super admin with a live platform elevation). The server writes companies only through
--     the security-definer functions platform_create_company and platform_set_company_status (0006), which check the same thing and run as
--     the table owner, so they are not affected; bootstrap_company (0004) is the owner's, in the SQL editor. selvara_app never deleted a
--     company (no grant); that stays so.
--   - public.platform_staff: the server never writes it (it reads a person's staff role in src/server/directory.ts and the super admins in
--     src/server/platform.ts); staff are added and changed by the owner in the SQL editor (docs/guides/SUPABASE.md section 5). So the
--     application role loses insert, update and delete on it, and restrictive policies refuse those writes too, should a grant come back.
--     Reading is unchanged.

insert into public.schema_version (version, name, applied_ms) values (21, '0021_platform_tables_elevated', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- Companies: written by the application role only with a live elevation of an active platform super admin.
drop policy if exists app_tenants_elevated_ins on public.tenants;
create policy app_tenants_elevated_ins on public.tenants as restrictive for insert to selvara_app with check (public.app_elevated_super());
drop policy if exists app_tenants_elevated_upd on public.tenants;
create policy app_tenants_elevated_upd on public.tenants as restrictive for update to selvara_app
  using (public.app_elevated_super()) with check (public.app_elevated_super());
drop policy if exists app_tenants_no_delete on public.tenants;
create policy app_tenants_no_delete on public.tenants as restrictive for delete to selvara_app using (false);
revoke delete, truncate on public.tenants from selvara_app;

-- Platform staff: never written by the application role.
revoke insert, update, delete, truncate on public.platform_staff from selvara_app;
drop policy if exists app_platform_staff_no_ins on public.platform_staff;
create policy app_platform_staff_no_ins on public.platform_staff as restrictive for insert to selvara_app with check (false);
drop policy if exists app_platform_staff_no_upd on public.platform_staff;
create policy app_platform_staff_no_upd on public.platform_staff as restrictive for update to selvara_app using (false) with check (false);
drop policy if exists app_platform_staff_no_del on public.platform_staff;
create policy app_platform_staff_no_del on public.platform_staff as restrictive for delete to selvara_app using (false);

notify pgrst, 'reload schema';
