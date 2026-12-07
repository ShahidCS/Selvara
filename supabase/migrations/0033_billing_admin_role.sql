-- Billing admin, a new company role (docs/architecture/DECISIONS.md, the owner's decision of 2026-12-06). Run after 0032, in each project (staging first),
-- BEFORE deploying the code that needs schema 33 (the server refuses an older database: SCHEMA_OUTDATED). Safe to run more than once, and
-- while the previous release is live: that release never writes the new role and calls the replaced function with the same arguments.
--
-- A Billing admin ('billing') sees Billing & Invoices, My Work, Help and their own account, and nothing else (front-end/src/data/roles.json,
-- ROLE_MODS). Like every company role it signs in with an authenticator app. It is granted under Team, by an invitation or a role change
-- that a second, different company admin approves (team-invite and team-role approvals, 0005; approval_vote_guard keeps the requester out).
--
--   - memberships.role (0003) and invitations.role (0005) also accept 'billing'. Every other value is refused as before.
--   - company_billing_request (0010), a plan change asked for or a payment started, is open to an active Billing admin of the session's
--     company as well as to an active company admin. Nothing else changes: the same two kinds, the same record, the same grants. Every other
--     function that names a role (the audit verification, 0009 and 0020; the closing access, 0022; the admins listed to platform staff, 0010)
--     keeps its list: a Billing admin is none of them.

insert into public.schema_version (version, name, applied_ms) values (33, '0033_billing_admin_role', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- The role checks. The column checks were declared inline (0003, 0005), so Postgres named them; drop whichever check on the column lists the
-- company roles, then add the wider one under a fixed name. Running this again drops and re-adds the same check.
-- ---------------------------------------------------------------------------------------------------------------------------------------
do $$
declare t text; c record;
begin
  foreach t in array array['memberships', 'invitations'] loop
    for c in
      select con.conname from pg_constraint con
      where con.conrelid = format('public.%I', t)::regclass and con.contype = 'c' and pg_get_constraintdef(con.oid) like '%role%' and pg_get_constraintdef(con.oid) like '%viewer%'
    loop
      execute format('alter table public.%I drop constraint %I', t, c.conname);
    end loop;
    execute format('alter table public.%I add constraint %I check (role in (''admin'',''owner'',''analyst'',''employee'',''auditor'',''vendor'',''viewer'',''billing''))', t, t || '_role_check');
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- A company's own billing request (0010), now also from its Billing admins.
-- ---------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.company_billing_request(p_id text, p_kind text, p_data jsonb, p_at bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t uuid := public.app_tenant();
begin
  if t is null or public.app_platform() or not exists (
    select 1 from public.memberships m where m.tenant_id = t and m.user_id = public.app_user() and m.status = 'Active' and m.role in ('admin', 'billing')
  ) then raise exception 'company admins and billing admins only' using errcode = '42501'; end if;
  if p_kind not in ('billing-plan-request', 'billing-checkout') then raise exception 'unknown request' using errcode = '22023'; end if;
  insert into public.platform_records (kind, id, tenant_id, data, created_ms, updated_ms, updated_by)
  values (p_kind, p_id, t, p_data, p_at, p_at, public.app_user());
end $$;
revoke all on function public.company_billing_request(text, text, jsonb, bigint) from public, anon, authenticated, service_role;
grant execute on function public.company_billing_request(text, text, jsonb, bigint) to selvara_app;

notify pgrst, 'reload schema';
