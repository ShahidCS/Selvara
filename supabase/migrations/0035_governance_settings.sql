-- Governance settings registry (DECISIONS.md "Role journeys review" 1, 6, 7 and 8; ROLE_JOURNEYS_REVIEW.md section 13.2; schema version 35).
--
--   * tenant_settings.governance: a company's own setting values, each with its version, who set it, when and why, and the company admins the
--     Company Owner delegated settings to. Written by the server through the application role (row level security: the session's company),
--     which checks the rules in src/lib/governance.ts: the Company Owner or a delegate; tightening at once, loosening only when a second
--     company admin approves (the approvals engine, kind team-setting).
--   * governance_platform: what Selvara sets per company: the plan tier (Standard or Regulated) and the settings it locked, each with a reason.
--     Company members read their own row; only platform_set_governance writes it, for an elevated platform super admin applying a platform
--     request (kind platform-governance) that another super admin approves. The company's log records the change.

insert into public.schema_version (version, name, applied_ms) values (35, '0035_governance_settings', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.tenant_settings add column if not exists governance jsonb not null default '{"values": {}, "delegates": []}'::jsonb;
alter table public.tenant_settings drop constraint if exists tenant_settings_governance_check;
alter table public.tenant_settings add constraint tenant_settings_governance_check
  check (jsonb_typeof(governance) = 'object' and jsonb_typeof(coalesce(governance -> 'values', '{}'::jsonb)) = 'object'
    and jsonb_typeof(coalesce(governance -> 'delegates', '[]'::jsonb)) = 'array');

create table if not exists public.governance_platform (
  tenant_id uuid primary key references public.tenants (id),
  tier text not null default 'standard' check (tier in ('standard', 'regulated')),
  locks jsonb not null default '{}'::jsonb check (jsonb_typeof(locks) = 'object'),
  updated_ms bigint not null,
  updated_by uuid,
  approval_id uuid
);
alter table public.governance_platform enable row level security;
drop policy if exists app_governance_platform_read on public.governance_platform;
create policy app_governance_platform_read on public.governance_platform for select to selvara_app
  using (tenant_id = public.app_tenant() or public.app_platform());
revoke all on public.governance_platform from public, anon, authenticated;
grant select on public.governance_platform to selvara_app;
grant select on public.governance_platform to service_role;

-- Applies an approved platform request: in the decision's transaction (the engine records the vote and marks it Approved first), for the
-- elevated super admin who voted and did not ask for it. The company, tier and locks are read from the request itself, never passed in, and
-- a request is applied once. Writes the company's own entry.
drop function if exists public.platform_set_governance(uuid, text, jsonb, uuid); -- an earlier draft of this migration
create or replace function public.platform_set_governance(p_approval uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare a record; ms bigint := public.app_now_ms(); before text; t uuid; tr text; lk jsonb;
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  select x.* into a from public.approvals x where x.id = p_approval and x.domain = 'admin' and x.kind = 'platform-governance' for update;
  if not found or a.status <> 'Approved' then raise exception 'no approved governance request' using errcode = '42501'; end if;
  if a.requested_by = public.app_user() or not exists (select 1 from public.approval_votes v where v.approval_id = a.id and v.by_user = public.app_user()) then
    raise exception 'segregation of duties: only the approving super admin applies it' using errcode = '42501'; end if;
  t := (a.payload ->> 'companyId')::uuid; tr := a.payload ->> 'tier'; lk := coalesce(a.payload -> 'locks', '{}'::jsonb);
  if t is distinct from a.subject_ref::uuid or tr not in ('standard', 'regulated') or jsonb_typeof(lk) <> 'object' then raise exception 'invalid governance request' using errcode = '22023'; end if;
  if exists (select 1 from public.governance_platform where tenant_id = t and approval_id = a.id) then raise exception 'this request was already applied' using errcode = '42501'; end if;
  if not exists (select 1 from public.tenants where id = t and status <> 'Closed') then return false; end if;
  select tier into before from public.governance_platform where tenant_id = t;
  insert into public.governance_platform (tenant_id, tier, locks, updated_ms, updated_by, approval_id) values (t, tr, lk, ms, public.app_user(), a.id)
  on conflict (tenant_id) do update set tier = excluded.tier, locks = excluded.locks, updated_ms = excluded.updated_ms, updated_by = excluded.updated_by, approval_id = excluded.approval_id;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  values (ms, 'Platform', 'governance.platform.changed', 'Plan tier ' || coalesce(before, 'standard') || ' → ' || tr || '; locked: '
    || coalesce((select string_agg(k, ', ' order by k) from jsonb_object_keys(lk) k), 'none') || '; set by Selvara platform staff (' || a.id || ')',
    'Access', 'ws', 'database', t);
  return true;
end $$;
revoke all on function public.platform_set_governance(uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_set_governance(uuid) to selvara_app;

notify pgrst, 'reload schema';
