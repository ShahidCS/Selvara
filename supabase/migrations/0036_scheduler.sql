-- The scheduler (DECISIONS.md "Role journeys review" item 9; ROLE_JOURNEYS_REVIEW.md section 13.4; schema version 36).
--
--   * scheduler_tenants(): every active company's id, for the hourly scheduler (server/scheduler.ts runTick), which then works inside each
--     company with that company's own context, as any request does. The scheduled jobs only (no person, the platform flag and
--     app.system = 'retention-purge', as 0027 evidence_request_tenants); it returns company ids and nothing else.
--   * scheduler_log(action, target, at): the run's line in the platform's log, written by System: system.job.run (counts per job) or
--     system.job.failed (the job and how many companies it failed for). The scheduled jobs only; no other action is accepted.
--
-- No table changes. The jobs' stamps (what was already sent) are workspace records of kind job-stamp in each company, under its row level
-- security like any record. Safe to run twice.

insert into public.schema_version (version, name, applied_ms) values (36, '0036_scheduler', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

create or replace function public.scheduler_tenants() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the scheduled jobs' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(t.id order by t.id) from public.tenants t where t.status = 'Active'), '[]'::jsonb);
end $$;

create or replace function public.scheduler_log(p_action text, p_target text, p_at bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the scheduled jobs' using errcode = '42501'; end if;
  if p_action not in ('system.job.run', 'system.job.failed') then
    raise exception 'not a scheduler entry' using errcode = '22023'; end if;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id)
    values (p_at, 'System', p_action, left(coalesce(p_target, ''), 1000), 'System', 'admin', 'system', null, null);
end $$;

revoke all on function public.scheduler_tenants(), public.scheduler_log(text, text, bigint) from public, anon, authenticated, service_role;
grant execute on function public.scheduler_tenants(), public.scheduler_log(text, text, bigint) to selvara_app;
