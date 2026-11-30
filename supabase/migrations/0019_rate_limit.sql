-- The general request rate limit (owner's decision 2026-11-30; src/server/core.ts overLimit). Run after 0018, in each project (staging
-- first). Safe to run more than once.
--
-- Every API request counts against its client (the session when signed in, the network address otherwise) in a one-minute window; the
-- server refuses with 429 above the limit. rate_hit counts one request atomically and returns the window's count so far, in one round
-- trip: one row per client and kind (reads, writes) in public.kv, namespace 'rate', reset when its window has passed; expired rows are
-- removed by the daily retention purge (0017, "expired short-lived entries"). A read-then-write in the server would let concurrent requests slip past the limit.

insert into public.schema_version (version, name, applied_ms) values (19, '0019_rate_limit', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

create or replace function public.rate_hit(p_ns text, p_key text, p_window_ms bigint, p_now bigint) returns integer
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  if p_ns !~ '^[a-z][a-z0-9-]{0,31}$' or length(p_key) not between 1 and 200 or p_window_ms not between 1000 and 86400000 then
    raise exception 'invalid rate key' using errcode = '22023'; end if;
  insert into public.kv as k (ns, key, value, expires_ms)
    values (p_ns, p_key, jsonb_build_object('start', p_now, 'n', 1), p_now + p_window_ms)
  on conflict (ns, key) do update set
    value = case when coalesce((k.value ->> 'start')::bigint, 0) + p_window_ms <= p_now
      then jsonb_build_object('start', p_now, 'n', 1)
      else jsonb_build_object('start', (k.value ->> 'start')::bigint, 'n', coalesce((k.value ->> 'n')::int, 0) + 1) end,
    expires_ms = case when coalesce((k.value ->> 'start')::bigint, 0) + p_window_ms <= p_now then p_now + p_window_ms else k.expires_ms end
  returning (value ->> 'n')::int into n;
  return n;
end $$;

-- Called by the server's store (service role), never by a browser.
revoke all on function public.rate_hit(text, text, bigint, bigint) from public, anon, authenticated;
grant execute on function public.rate_hit(text, text, bigint, bigint) to service_role;

notify pgrst, 'reload schema';
