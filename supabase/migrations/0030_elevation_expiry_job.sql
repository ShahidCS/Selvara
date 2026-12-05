-- The daily job records platform elevations whose holder never came back (Low batch 3a follow-up, GAP-086; owner's answer of 2026-12-05).
-- Run after 0029, in each project (staging first), BEFORE deploying the code that needs schema 30 (the server refuses an older database:
-- SCHEMA_OUTDATED). Safe to run more than once, and while the previous release is live: it adds one function, which that release never calls.
--
-- Since batch 3a a platform elevation that ran out is closed at its end time and recorded (platform.elevation.expired, by "System") on its
-- holder's next Admin Console request or at sign-out. Row level security lets only the holder close their own elevation (0003, app_elevations
-- "with check (user_id = app_user())"), so an elevation whose holder never returned stayed open in the table, unrecorded. It stopped working at
-- its end time either way: every check of a live elevation also requires expires_ms in the future.
--
-- close_ran_out_elevations(limit): the scheduled jobs only (no person, the platform flag and app.system = 'retention-purge', as 0017, 0023 and
-- 0027). It closes at most `limit` (1 to 50) platform elevations (tenant_id null; a support grant's elevation ends with its grant, 0007)
-- whose end time has passed by the database's own clock, oldest first, setting ended_ms to their end time and nothing else, and returns them
-- with the holder's name. The server writes platform.elevation.expired for each in the same transaction (server/expiry.ts recordAllRanOut), so
-- an elevation is closed only together with its entry. Rows the holder's own request is closing at that moment are skipped (SKIP LOCKED), and
-- a row already closed is never taken, so no elevation is recorded twice. A live elevation can never be closed by this function: the time is
-- the database's, not the caller's.

insert into public.schema_version (version, name, applied_ms) values (30, '0030_elevation_expiry_job', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

create or replace function public.close_ran_out_elevations(p_limit integer)
returns table (id uuid, user_id uuid, person text, reason text, ticket text, started_ms bigint, expires_ms bigint)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare now_ms bigint := public.app_now_ms(); lim integer := greatest(1, least(coalesce(p_limit, 50), 50));
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the scheduled jobs' using errcode = '42501'; end if;
  return query
    with due as (
      select e.id from public.elevations e
       where e.tenant_id is null and e.ended_ms is null and e.expires_ms <= now_ms
       order by e.expires_ms, e.id
       limit lim
       for update skip locked)
    update public.elevations e set ended_ms = e.expires_ms
      from due
     where e.id = due.id
    returning e.id, e.user_id, coalesce((select p.person from public.profiles p where p.id = e.user_id), 'A platform super admin'), e.reason, e.ticket,
      e.started_ms, e.expires_ms;
end $$;

revoke all on function public.close_ran_out_elevations(integer) from public, anon, authenticated, service_role;
grant execute on function public.close_ran_out_elevations(integer) to selvara_app;

notify pgrst, 'reload schema';
