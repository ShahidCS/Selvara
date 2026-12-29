-- The right to manage governance settings ends with the Company Admin role, and the end of every support session is recorded (SOD_MATRIX
-- sections 2 and 24; schema version 51). Run after 0050, in each project (staging first), BEFORE deploying the code that needs schema 51 (the
-- server refuses an older database: SCHEMA_OUTDATED). Safe to run more than once, and while the previous release is live: it adds three
-- triggers and one function, changes no table, and the previous release never writes the same entries itself.
--
--   * Governance settings: only an active Company Admin holds a delegated right (tenant_settings.governance, `delegates`). When a member stops
--     being one, on any path (a role change, a suspension, offboarding, the identity provider, a platform-assisted decision), the right is
--     taken off the list in the same transaction and recorded (governance.delegate.removed, by "System"). It does not come back with the role or
--     the membership: the Company Owner gives it again. A stored list never keeps anyone else, whatever writes it. The rights left over from
--     before are taken off once, each recorded.
--   * Support sessions: a session that ends because its time ran out or because the company revoked the grant is recorded once, with its cause,
--     in the company's log (support.access.ended) and in the platform's (platform.support.ended), by "System", whatever closes it. Once the
--     company is deleted, in the platform's only: nothing is written for a deleted company again. One a person
--     ends is recorded by platform_close_workspace (0007) and the server, as before.
--   * close_ran_out_support_session(): the scheduled jobs only (as close_ran_out_elevations, 0030). It closes the oldest support session whose
--     time has passed by the database's own clock, one in a transaction (each locks its company's log), so a session whose holder never came
--     back is recorded too. A live session is never closed by it.

insert into public.schema_version (version, name, applied_ms) values (51, '0051_governance_rights_and_support_ends', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- Governance settings: the delegates are active Company Admins.
create or replace function public.settings_delegates_active() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if jsonb_array_length(coalesce(new.governance -> 'delegates', '[]'::jsonb)) = 0 then return new; end if;
  new.governance := jsonb_set(new.governance, '{delegates}', coalesce((select jsonb_agg(d.v order by d.n)
    from jsonb_array_elements_text(new.governance -> 'delegates') with ordinality as d (v, n)
    where exists (select 1 from public.memberships m where m.tenant_id = new.tenant_id and m.user_id::text = d.v and m.role = 'admin' and m.status = 'Active')), '[]'::jsonb));
  return new;
end $$;

create or replace function public.membership_settings_right_end() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare g jsonb;
begin
  if old.role <> 'admin' or old.status <> 'Active' or (new.role = 'admin' and new.status = 'Active') then return null; end if;
  -- locked first: a change of the settings at this moment is waited for, and the list is read as it left it
  select s.governance into g from public.tenant_settings s where s.tenant_id = new.tenant_id for update;
  if not found or not (coalesce(g -> 'delegates', '[]'::jsonb) ? new.user_id::text) then return null; end if;
  update public.tenant_settings set governance = jsonb_set(g, '{delegates}', (g -> 'delegates') - new.user_id::text) where tenant_id = new.tenant_id;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  values (public.app_now_ms(), 'System', 'governance.delegate.removed',
    coalesce((select p.person from public.profiles p where p.id = new.user_id), 'A member') || '; no longer an active Company Admin', 'Access', 'ws', 'database', new.tenant_id);
  return null;
end $$;
drop trigger if exists membership_settings_right_end on public.memberships;
create trigger membership_settings_right_end after update of role, status on public.memberships for each row execute function public.membership_settings_right_end();

-- Once: the rights of people who are no longer active Company Admins (none is left when this runs again).
do $$
declare s record; d text;
begin
  for s in select t.tenant_id, t.governance as g from public.tenant_settings t where jsonb_array_length(coalesce(t.governance -> 'delegates', '[]'::jsonb)) > 0 order by t.tenant_id for update loop
    for d in select x from jsonb_array_elements_text(s.g -> 'delegates') as x
      where not exists (select 1 from public.memberships m where m.tenant_id = s.tenant_id and m.user_id::text = x and m.role = 'admin' and m.status = 'Active') loop
      insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
      values (public.app_now_ms(), 'System', 'governance.delegate.removed',
        coalesce((select p.person from public.profiles p where p.id::text = d), 'A former member') || '; no longer an active Company Admin', 'Access', 'ws', 'database', s.tenant_id);
      update public.tenant_settings t set governance = jsonb_set(t.governance, '{delegates}', (t.governance -> 'delegates') - d) where t.tenant_id = s.tenant_id;
    end loop;
  end loop;
end $$;
drop trigger if exists settings_delegates_active on public.tenant_settings;
create trigger settings_delegates_active before insert or update of governance on public.tenant_settings for each row execute function public.settings_delegates_active();

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- Support sessions: the end nobody asked for is recorded, once, in both logs (a deleted company has none any more).
create or replace function public.support_session_ended() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare ms bigint := public.app_now_ms(); cause text; what text;
begin
  if new.ended_ms >= new.expires_ms then
    cause := 'ran out at ' || to_char(to_timestamp(new.expires_ms / 1000.0) at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC';
  elsif exists (select 1 from public.support_grants g where g.id = new.grant_id and g.revoked_ms is not null) then
    cause := 'the company revoked the support grant';
  else return null; end if; -- ended by the person: platform_close_workspace and the server record it
  what := new.ticket || '; ' || coalesce((select p.person from public.profiles p where p.id = new.user_id), 'Platform staff') || ' (Selvara platform): ' || cause;
  -- the company's log ends with the company (0022 close_company_delete): the row is locked, so a deletion at this moment is waited for
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  select ms, 'System', 'support.access.ended', 'Ticket ' || what, 'Access', 'ws', 'database', c.id from public.tenants c where c.id = new.tenant_id and c.status <> 'Closed' for key share;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  values (ms, 'System', 'platform.support.ended', coalesce((select c.ref from public.tenants c where c.id = new.tenant_id), 'company') || '; ticket ' || what, 'Access', 'admin', 'database', null);
  return null;
end $$;
drop trigger if exists support_session_ended on public.elevations;
create trigger support_session_ended after update of ended_ms on public.elevations for each row
  when (old.ended_ms is null and new.ended_ms is not null and new.tenant_id is not null) execute function public.support_session_ended();

create or replace function public.close_ran_out_support_session() returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare now_ms bigint := public.app_now_ms(); eid uuid;
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the scheduled jobs' using errcode = '42501'; end if;
  select e.id into eid from public.elevations e
   where e.tenant_id is not null and e.ended_ms is null and e.expires_ms <= now_ms order by e.expires_ms, e.id limit 1 for update skip locked;
  if eid is null then return null; end if;
  update public.elevations e set ended_ms = e.expires_ms where e.id = eid;
  return eid;
end $$;

revoke all on function public.settings_delegates_active(), public.membership_settings_right_end(), public.support_session_ended(), public.close_ran_out_support_session()
  from public, anon, authenticated, service_role;
grant execute on function public.close_ran_out_support_session() to selvara_app;

notify pgrst, 'reload schema';
