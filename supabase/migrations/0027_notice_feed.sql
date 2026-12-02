-- Phase 4a: the notification feed (the bell in production) and the evidence request reminder job (WS4). Run after 0026, in each project
-- (staging first). Safe to run more than once, and while the previous release is live (the new columns are optional and unused by it).
--
-- No new table: the in-app notices (0001) gain three optional columns.
--   - tenant_id: the company a notice is about (null: about the person's own account, such as "your password was changed"). The feed shows a
--     person the notices of the company their session works in, and their account notices; never another company's.
--   - link: the page of the record the notice is about ("/ws/work/ER-3"), an internal path only (checked here and by the server).
--   - read_ms: when the person marked it read (null: unread). Only the server writes it, for the notice's own person (service role, as before;
--     row level security keeps every other role out, 0001).
-- Notices written before this migration have no company and no link: they show as account notices, unread until marked read.
-- The retention purge (0017, 0026) and account erasure (0015) keep working on notices unchanged (they delete by person and age).
--
-- evidence_request_tenants(): the companies (active ones only) that have evidence requests waiting for their assignee (Open or returned), for
-- the reminder job (server/ws/evidenceRequests.ts runReminders): it then works inside each company with that company's own context, as any
-- request does. The scheduled jobs only, as the purge job (no person, the platform flag and app.system = 'retention-purge'); it returns
-- company ids and nothing else.

insert into public.schema_version (version, name, applied_ms) values (27, '0027_notice_feed', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.notices add column if not exists tenant_id uuid references public.tenants (id) on delete cascade;
alter table public.notices add column if not exists link text;
alter table public.notices add column if not exists read_ms bigint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'notices_link_internal' and conrelid = 'public.notices'::regclass) then
    alter table public.notices add constraint notices_link_internal check (link is null or (length(link) <= 200 and link ~ '^/(ws|auth|admin|help)(/[A-Za-z0-9._-]+)*$' and link !~ '/\.\.?(/|$)'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'notices_read_after' and conrelid = 'public.notices'::regclass) then
    alter table public.notices add constraint notices_read_after check (read_ms is null or read_ms >= 0);
  end if;
end $$;
-- the feed (newest first, per person and company) and the unread count
create index if not exists notices_user_tenant on public.notices (user_id, tenant_id, at_ms desc, id desc);
create index if not exists notices_user_unread on public.notices (user_id, tenant_id) where read_ms is null;

create index if not exists ws_records_open_requests on public.ws_records (tenant_id)
  where kind = 'evidence-request' and deleted_ms is null and (data ->> 'status') in ('Open', 'Rejected');

create or replace function public.evidence_request_tenants() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the scheduled jobs' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(x.tenant_id order by x.tenant_id) from (
      select distinct w.tenant_id from public.ws_records w join public.tenants t on t.id = w.tenant_id
       where w.kind = 'evidence-request' and w.deleted_ms is null and (w.data ->> 'status') in ('Open', 'Rejected') and t.status = 'Active') x), '[]'::jsonb);
end $$;

revoke all on function public.evidence_request_tenants() from public, anon, authenticated, service_role;
grant execute on function public.evidence_request_tenants() to selvara_app;

notify pgrst, 'reload schema';
