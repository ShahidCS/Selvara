-- Audit chain verification also checks the head, and an exported head can be checked later (GAP-069, docs/rbac-gap-report.md). Run after
-- 0019, in each project (staging first). Safe to run more than once.
--
-- Until now audit_verify walked the entries of a scope from the genesis hash and stopped at the newest one it found, so deleting the newest
-- entries went unnoticed until another entry was appended. Now:
--   - audit_chain_status(scope) walks the chain as before and then compares the newest entry with the head kept in audit_chain (its number
--     and hash): a head beyond the newest entry means the newest entries were removed; a different hash means the newest entry was replaced;
--     entries beyond the head mean the head was rewound. audit_verify returns the first chain number that fails, as before, so the platform
--     and company verify functions (0006, 0009) report it without change.
--   - audit_anchor_status(scope, n, hash) says whether the chain still contains a head recorded earlier outside the database (the server
--     writes the head into every audit log export and evidence package): the entry n exists with that hash and n is not beyond the head.
--     A database owner can still rewrite the chain and the head together; what was delivered outside the database cannot be rewritten,
--     so checking an exported head detects it for everything up to that head.
--   - platform_audit_head and company_audit_head return the head to record in an export; platform_audit_check and company_audit_check run
--     the full check with an optional exported head. The verify functions keep their checks: platform staff for the platform, company
--     admins for their company; the head (a number and a hash, no content) is readable by any active member of the session's company,
--     because engagement reports carry it.

insert into public.schema_version (version, name, applied_ms) values (20, '0020_audit_chain_head', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- The scope's chain: every entry recomputed (as 0014's audit_verify), then the newest entry against audit_chain's head.
-- Returns {firstBad, reason, entries, last: {n, hash}, head: {n, hash}}; firstBad is null when everything verifies. Reasons:
--   entry        an entry's hash or link does not verify (firstBad is that entry)
--   gap          an entry is missing between two others (firstBad is the missing number)
--   head-ahead   the head is beyond the newest entry: the newest entries were removed (firstBad is the first missing number)
--   head-hash    the newest entry is not the one the head names (firstBad is the newest entry)
--   head-behind  entries exist beyond the head: the head was rewound (firstBad is the first entry beyond it)
--   no-head      entries exist but the scope has no head (firstBad is 1)
create or replace function public.audit_chain_status(scope_name text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r record; prev text := repeat('0', 64); h text; cnt bigint := 0; last_n bigint := 0; last_h text := repeat('0', 64); hn bigint; hh text;
  bad bigint; why text;
begin
  for r in select * from public.audit_log where chain_n is not null and coalesce(tenant_id::text, 'platform') = scope_name order by chain_n loop
    if r.hash_v = 2 then
      if r.pii_hash is null or (r.pii_salt is not null and r.pii_hash is distinct from public.audit_pii_hash(r.pii_salt, r.actor, r.target, r.ip))
        or (r.pii_salt is null and r.redacted_ms is null) then bad := r.chain_n; why := 'entry'; exit; end if;
      h := public.audit_hash_v2(scope_name, r.chain_n, prev, r.at_ms, r.actor_id, r.action, r.cat, r.space, r.request_id, r.basis, r.pii_hash);
    else
      h := encode(sha256(convert_to(concat_ws(chr(31), scope_name, r.chain_n::text, prev, r.at_ms::text, coalesce(r.actor_id::text, ''),
        r.actor, r.action, r.target, r.cat, r.space, r.ip, coalesce(r.request_id, ''), coalesce(r.basis, '')), 'UTF8')), 'hex');
    end if;
    if r.chain_n <> last_n + 1 then bad := last_n + 1; why := 'gap'; exit; end if;
    if r.prev_hash is distinct from prev or r.hash is distinct from h then bad := r.chain_n; why := 'entry'; exit; end if;
    prev := r.hash; last_n := r.chain_n; last_h := r.hash; cnt := cnt + 1;
  end loop;
  select n, last_hash into hn, hh from public.audit_chain where scope = scope_name;
  if bad is null then
    if hn is null then
      if last_n > 0 then bad := 1; why := 'no-head'; end if;
    elsif hn > last_n then bad := last_n + 1; why := 'head-ahead';
    elsif hn < last_n then bad := hn + 1; why := 'head-behind';
    elsif hh is distinct from last_h then bad := last_n; why := 'head-hash';
    end if;
  end if;
  return jsonb_build_object('firstBad', bad, 'reason', why, 'entries', cnt,
    'last', jsonb_build_object('n', last_n, 'hash', last_h), 'head', jsonb_build_object('n', coalesce(hn, 0), 'hash', coalesce(hh, repeat('0', 64))));
end $$;

-- 0014's contract, with the head check: the first chain_n that does not verify, or null.
create or replace function public.audit_verify(scope_name text) returns bigint language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return (public.audit_chain_status(scope_name) ->> 'firstBad')::bigint;
end $$;

-- Whether the scope's chain still contains a head recorded earlier: {n, hash, contained, reason}. Reasons: ok, beyond-head (n is beyond the
-- current head: entries were removed and the head rewound, or the record is from elsewhere), missing (no entry n), hash-differs (entry n
-- is not the one recorded: the chain was rewritten).
create or replace function public.audit_anchor_status(scope_name text, expect_n bigint, expect_hash text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare hn bigint; got text; why text;
begin
  if expect_n is null or expect_n < 1 or expect_hash is null or expect_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'an exported head is an entry number and a 64-character SHA-256 hash' using errcode = '22023'; end if;
  select n into hn from public.audit_chain where scope = scope_name;
  select hash into got from public.audit_log where chain_n = expect_n and coalesce(tenant_id::text, 'platform') = scope_name;
  why := case when expect_n > coalesce(hn, 0) then 'beyond-head' when got is null then 'missing' when got <> expect_hash then 'hash-differs' else 'ok' end;
  return jsonb_build_object('n', expect_n, 'hash', expect_hash, 'contained', why = 'ok', 'reason', why);
end $$;

-- The head to record in an export: {scope, n, hash}.
create or replace function public.audit_head(scope_name text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('scope', scope_name, 'n', coalesce((select n from public.audit_chain where scope = scope_name), 0),
    'hash', coalesce((select last_hash from public.audit_chain where scope = scope_name), repeat('0', 64)))
$$;

-- Platform staff: the platform chain.
create or replace function public.platform_audit_head() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.app_platform_role() is null then raise exception 'platform staff only' using errcode = '42501'; end if;
  return public.audit_head('platform');
end $$;
create or replace function public.platform_audit_check(expect_n bigint, expect_hash text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s jsonb;
begin
  if public.app_platform_role() is null then raise exception 'platform staff only' using errcode = '42501'; end if;
  s := public.audit_chain_status('platform');
  if expect_n is not null or expect_hash is not null then s := s || jsonb_build_object('anchor', public.audit_anchor_status('platform', expect_n, expect_hash)); end if;
  return s;
end $$;

-- A company: the head for any active member of the session's company (engagement reports carry it); the check for its admins (as 0009).
create or replace function public.company_audit_head() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t uuid := public.app_tenant();
begin
  if t is null or public.app_platform() or not exists (
    select 1 from public.memberships m where m.tenant_id = t and m.user_id = public.app_user() and m.status = 'Active'
  ) then raise exception 'members of the company only' using errcode = '42501'; end if;
  return public.audit_head(t::text);
end $$;
create or replace function public.company_audit_check(expect_n bigint, expect_hash text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t uuid := public.app_tenant(); s jsonb;
begin
  if t is null or public.app_platform() or not exists (
    select 1 from public.memberships m where m.tenant_id = t and m.user_id = public.app_user() and m.status = 'Active' and m.role = 'admin'
  ) then raise exception 'company admins only' using errcode = '42501'; end if;
  s := public.audit_chain_status(t::text);
  if expect_n is not null or expect_hash is not null then s := s || jsonb_build_object('anchor', public.audit_anchor_status(t::text, expect_n, expect_hash)); end if;
  return s;
end $$;

-- Grants. The internal functions are for the database owner only; the application role runs the four checked entry points.
revoke all on function public.audit_chain_status(text), public.audit_anchor_status(text, bigint, text), public.audit_head(text)
  from public, anon, authenticated, service_role, selvara_app;
revoke all on function public.audit_verify(text) from public, anon, authenticated;
revoke all on function public.platform_audit_head(), public.platform_audit_check(bigint, text), public.company_audit_head(), public.company_audit_check(bigint, text)
  from public, anon, authenticated, service_role;
grant execute on function public.platform_audit_head(), public.platform_audit_check(bigint, text), public.company_audit_head(), public.company_audit_check(bigint, text)
  to selvara_app;

notify pgrst, 'reload schema';
