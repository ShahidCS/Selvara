-- Server timestamps on every workspace and platform record (phase 2, WS7). Run after 0024, in each environment (staging first, then
-- production). Safe to run more than once.
--
-- ws_records (0008) and platform_records (0010) already keep created_ms, updated_ms and updated_by, written by the server from its own
-- clock (the same clock as the record's audit entry). This migration adds who created a record and makes the database the authority on
-- the "who" and on the creation stamp:
--   - created_by: the person whose session inserted the record (app.user_id), never a value the application sends; null for someone
--     without an account (an API key, a vendor contact, a public visitor) and for platform jobs (retention purge, account erasure).
--   - created_ms and created_by never change after the insert; updated_by is the person whose session made the change (null for a
--     platform job: an erasure or a purge changes a company's record as "System"); updated_ms never goes back in time.
--   - created_backfilled: true for records that existed before this migration, whose creator was derived from the audit log (below)
--     or is unknown (created_by stays null). New records are false.
--
-- Backfill (once, when the columns are added): a record's creator is the actor of the audit entry written in the same unit of work as its
-- insert. The server stamps both with the same instant, so the entry is found by the company, at_ms = created_ms and an actor id, and:
--   1. the entry whose target starts with the record's id as a whole word ("EV-209 v1 collected by ...", "R-014: ..."); else
--   2. any entry at that instant, if every such entry has the same actor (one unit of work, one person).
-- Otherwise created_by stays null. The backfill does not change a record's version or data, so nobody's open copy becomes stale.

insert into public.schema_version (version, name, applied_ms) values (25, '0025_record_timestamps', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ws_records' and column_name = 'created_by') then
    alter table public.ws_records add column created_by uuid references public.profiles (id);
    alter table public.ws_records add column created_backfilled boolean not null default false;
    alter table public.ws_records disable trigger ws_records_guard; -- the backfill changes no version or data
    update public.ws_records w set created_backfilled = true, created_by = coalesce(
      (select a.actor_id from public.audit_log a
        where a.tenant_id = w.tenant_id and a.at_ms = w.created_ms and a.actor_id is not null
          and a.target ~ ('^' || regexp_replace(w.id, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '([^A-Za-z0-9_-]|$)')
          and exists (select 1 from public.profiles p where p.id = a.actor_id)
        order by a.seq limit 1),
      (select min(a.actor_id::text)::uuid from public.audit_log a
        where a.tenant_id = w.tenant_id and a.at_ms = w.created_ms and a.actor_id is not null
          and exists (select 1 from public.profiles p where p.id = a.actor_id)
        having count(distinct a.actor_id) = 1));
    alter table public.ws_records enable trigger ws_records_guard;
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'platform_records' and column_name = 'created_by') then
    alter table public.platform_records add column created_by uuid references public.profiles (id);
    alter table public.platform_records add column created_backfilled boolean not null default false;
    alter table public.platform_records disable trigger platform_records_guard;
    update public.platform_records set created_backfilled = true; -- platform records' creators are platform staff or the webhook: not derived
    alter table public.platform_records enable trigger platform_records_guard;
  end if;
end $$;

-- The stamps, set by the database. A company's record: the session's person, except a platform job (app.platform on), which is "System".
create or replace function public.ws_records_stamp() returns trigger language plpgsql set search_path = public, pg_temp as $$
declare who uuid := case when public.app_platform() then null else public.app_user() end;
begin
  if tg_op = 'INSERT' then
    new.created_ms := coalesce(new.created_ms, public.app_now_ms());
    new.created_by := who;
    new.created_backfilled := false;
    new.updated_ms := new.created_ms;
    new.updated_by := who;
  else
    new.created_ms := old.created_ms;
    new.created_by := old.created_by;
    new.created_backfilled := old.created_backfilled;
    new.updated_ms := greatest(coalesce(new.updated_ms, public.app_now_ms()), old.updated_ms);
    new.updated_by := who;
  end if;
  return new;
end $$;
drop trigger if exists ws_records_stamp on public.ws_records;
create trigger ws_records_stamp before insert or update on public.ws_records for each row execute function public.ws_records_stamp();

-- A platform record: platform staff write these, so their own id is kept (null for the webhook and the purge job, which have no person).
create or replace function public.platform_records_stamp() returns trigger language plpgsql set search_path = public, pg_temp as $$
declare who uuid := public.app_user();
begin
  if tg_op = 'INSERT' then
    new.created_ms := coalesce(new.created_ms, public.app_now_ms());
    new.created_by := who;
    new.created_backfilled := false;
    new.updated_ms := new.created_ms;
    new.updated_by := who;
  else
    new.created_ms := old.created_ms;
    new.created_by := old.created_by;
    new.created_backfilled := old.created_backfilled;
    new.updated_ms := greatest(coalesce(new.updated_ms, public.app_now_ms()), old.updated_ms);
    new.updated_by := who;
  end if;
  return new;
end $$;
drop trigger if exists platform_records_stamp on public.platform_records;
create trigger platform_records_stamp before insert or update on public.platform_records for each row execute function public.platform_records_stamp();

revoke all on function public.ws_records_stamp(), public.platform_records_stamp() from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
