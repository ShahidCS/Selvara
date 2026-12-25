-- A legal hold stops the deletion of a closed company, and the scheduler's last run is kept (gap BP-010: controls GOV-04 and ACC-15; gap
-- BP-011: control LOG-14; schema version 47). Run after 0046, in each project (staging first), BEFORE deploying the code that needs schema 47
-- (the server refuses an older database: SCHEMA_OUTDATED). Safe to run more than once, and while the previous release is live: it replaces
-- one function with the same signature and adds functions; no table changes.
--
--   * company_close_block (0022), with every earlier check unchanged, also refuses while any kind of the company's records is under a legal
--     hold (tenant_settings.retention, 0016: { "<kind>": { "hold": { ... } } }; a released hold leaves no "hold" key). close_company_delete
--     asks it on the day of deletion, so a hold placed at any time before the deletion stops it until it is released.
--   * platform_company_holds(): each company with a hold and the kinds held, for platform staff (they cannot read tenant_settings). Never
--     the reason of a hold or who placed it.
--   * scheduler_record_run(run): the last completed run of the scheduler (platform record scheduler-run, id last): when, and per job how many
--     succeeded and failed. A run that had the daily jobs ("daily": true) is also kept as id last-daily, so an hourly run after it does not
--     hide its result. The scheduled jobs only. scheduler_last_run() reads both, { "last": ..., "daily": ... }: null for one that never
--     completed.
-- Running 0022 again puts its company_close_block back: run this file again after it.

insert into public.schema_version (version, name, applied_ms) values (47, '0047_closure_hold_scheduler_run', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- The kinds of a company's records under a legal hold (none: an empty list). For the functions below only: no role may call it.
create or replace function public.company_held_kinds(p_tenant uuid) returns text[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(e.k order by e.k), '{}') from public.tenant_settings ts,
    jsonb_each(case when jsonb_typeof(ts.retention) = 'object' then ts.retention else '{}'::jsonb end) as e(k, v)
   where ts.tenant_id = p_tenant and jsonb_typeof(e.v -> 'hold') = 'object'
$$;

-- Why the company cannot be deleted now under the closure rules, or null (0022; the last check is new).
create or replace function public.company_close_block(p_tenant uuid, now_ms bigint) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare rec jsonb; a record; approved bigint; st text; held text[];
begin
  select data into rec from public.platform_records where kind = 'company-closure' and id = p_tenant::text and deleted_ms is null;
  if rec is null or rec ->> 'status' is distinct from 'Window' then return 'no approved closure is open for this company'; end if;
  select * into a from public.approvals
    where id::text = rec ->> 'approvalId' and kind = 'platform-company-close' and domain = 'admin' and tenant_id is null and status = 'Approved';
  if not found then return 'the closure has no approved request'; end if;
  if a.payload ->> 'companyId' is distinct from p_tenant::text then return 'the approved request is about another company'; end if;
  approved := public.company_close_approved_ms(p_tenant, a.id::text);
  if approved is null then return 'the request was not approved by a second super admin'; end if;
  select status into st from public.tenants where id = p_tenant;
  if st is distinct from 'Suspended' then return 'the company is not suspended for its closure'; end if;
  if approved > now_ms - 30::bigint * 86400000 then return 'the 30-day export window has not ended'; end if;
  held := public.company_held_kinds(p_tenant);
  if cardinality(held) > 0 then return 'a legal hold is active (' || array_to_string(held, ', ') || ')'; end if;
  return null;
end $$;

create or replace function public.platform_company_holds() returns table (tenant_id uuid, kinds text[])
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.app_platform_role() is null then raise exception 'platform staff only' using errcode = '42501'; end if;
  return query select t.id, h.kinds from public.tenants t cross join lateral (select public.company_held_kinds(t.id) as kinds) h
    where cardinality(h.kinds) > 0 order by t.id;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.scheduler_record_run(p_run jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare ms bigint := public.app_now_ms();
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the scheduled jobs' using errcode = '42501'; end if;
  if jsonb_typeof(p_run) is distinct from 'object' or jsonb_typeof(p_run -> 'finishedAt') is distinct from 'number'
    or jsonb_typeof(p_run -> 'jobs') is distinct from 'object' then
    raise exception 'not a scheduler run' using errcode = '22023'; end if;
  insert into public.platform_records as r (kind, id, tenant_id, data, created_ms, updated_ms, updated_by)
    select 'scheduler-run', x.id, null, p_run, ms, ms, null
      from unnest(case when p_run -> 'daily' = 'true'::jsonb then array['last', 'last-daily'] else array['last'] end) as x(id)
    on conflict (kind, id) do update set data = excluded.data, version = r.version + 1, updated_ms = ms, updated_by = null;
end $$;

create or replace function public.scheduler_last_run() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.app_platform() then raise exception 'the platform only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'last', (select r.data from public.platform_records r where r.kind = 'scheduler-run' and r.id = 'last' and r.deleted_ms is null),
    'daily', (select r.data from public.platform_records r where r.kind = 'scheduler-run' and r.id = 'last-daily' and r.deleted_ms is null));
end $$;

revoke all on function public.company_held_kinds(uuid), public.company_close_block(uuid, bigint), public.platform_company_holds(),
  public.scheduler_record_run(jsonb), public.scheduler_last_run() from public, anon, authenticated, service_role;
-- a repeated run also takes back a grant the application role should not have on the internal function
revoke all on function public.company_held_kinds(uuid) from selvara_app;
grant execute on function public.company_close_block(uuid, bigint), public.platform_company_holds(), public.scheduler_record_run(jsonb),
  public.scheduler_last_run() to selvara_app;

notify pgrst, 'reload schema';
