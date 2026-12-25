-- The daily check of every audit chain (gap BP-032: controls LOG-05 and LOG-14; schema version 49). Run after the migrations before it, in
-- each project (staging first), BEFORE deploying the code that needs schema 48 (the server refuses an older database: SCHEMA_OUTDATED).
-- Safe to run more than once, and while the previous release is live: it only adds functions; no table and no existing function changes.
--
--   * audit_chain_walk(scope, from, hash, max): at most `max` entries of one chain verified from the entry after `from`, with the checks of
--     audit_chain_status (0024), unchanged. It first makes sure entry `from` still has the hash it was verified with, and at the newest entry
--     checks the head (audit_chain), as audit_chain_status does. One statement, so entries added meanwhile are left to the next check. For
--     the function below only: no role may call it.
--   * audit_chain_check_due(): every chain with where its checks stand: the entry verified last, when the newest entry was last reached, and
--     when the whole chain was last verified. A chain that was checked before and has gone is listed too, unless the company was closed and
--     deleted (0022 close_company_delete removes its chain).
--   * audit_chain_check_step(scope, full, max): one step of a chain's check, and the new place kept (platform record audit-chain-check, id the
--     scope). full: from the first entry (a pass may take several steps and days; it goes on where it stopped); not full: from the entry
--     verified last. A full pass is finished only when the chain still contains the entry verified last: a chain rewritten whole, its head
--     included, verifies on its own. A step that finds a broken chain keeps the old place and records it as broken (entry, reason, when);
--     from then on every step answers that, and no clean pass removes it: whoever could rewrite the chain could also make it verify.
--   * audit_chain_check_anchors(heads): the lines of an earlier checkpoint (0023) the chains no longer contain, each recorded as broken in
--     the same way. Its signature is checked by the server first.
--   * audit_chain_check_clear(scope, found): ends the broken record found at that time, once the chain was repaired or its loss accepted. An
--     elevated platform super admin only; the server calls it in the approval of a request by another one (admin8.ts). The chain's head now
--     becomes the entry verified last, and the next run verifies the whole chain: one that is still broken is recorded again.
-- The due, step and anchors functions are for the scheduled jobs only. None returns an entry's content.

insert into public.schema_version (version, name, applied_ms) values (48, '0048_audit_chain_daily_check', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.audit_chain_walk(scope_name text, from_n bigint, from_hash text, p_max integer) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r record; prev text := repeat('0', 64); h text; cnt bigint := 0; last_n bigint := 0; last_h text := repeat('0', 64); hn bigint; hh text;
  bad bigint; why text; got text; reached boolean := false;
begin
  if from_n > 0 then
    select hash into got from public.audit_log where chain_n = from_n and coalesce(tenant_id::text, 'platform') = scope_name;
    if got is distinct from from_hash then
      return jsonb_build_object('firstBad', from_n, 'reason', case when got is null then 'missing' else 'hash-differs' end, 'n', from_n, 'hash', from_hash, 'entries', 0, 'done', false); end if;
    prev := from_hash; last_n := from_n; last_h := from_hash;
  end if;
  for r in select * from public.audit_log where chain_n is not null and coalesce(tenant_id::text, 'platform') = scope_name and chain_n > from_n order by chain_n limit p_max loop
    if r.hash_v = 3 then
      if r.pii_hash is null or (r.pii_salt is not null and r.pii_hash is distinct from public.audit_pii_hash_v3(r.pii_salt, r.actor, r.target, r.ip, r.changes))
        or (r.pii_salt is null and r.redacted_ms is null) then bad := r.chain_n; why := 'entry'; exit; end if;
      h := public.audit_hash_v3(scope_name, r.chain_n, prev, r.at_ms, r.actor_id, r.action, r.cat, r.space, r.request_id, r.basis,
        r.record_kind, r.record_id, r.on_behalf_of, r.pii_hash);
    else
      -- versions 1 and 2 never carry the structured columns
      if r.record_kind is not null or r.record_id is not null or r.on_behalf_of is not null or r.changes is not null then bad := r.chain_n; why := 'entry'; exit; end if;
      if r.hash_v = 2 then
        if r.pii_hash is null or (r.pii_salt is not null and r.pii_hash is distinct from public.audit_pii_hash(r.pii_salt, r.actor, r.target, r.ip))
          or (r.pii_salt is null and r.redacted_ms is null) then bad := r.chain_n; why := 'entry'; exit; end if;
        h := public.audit_hash_v2(scope_name, r.chain_n, prev, r.at_ms, r.actor_id, r.action, r.cat, r.space, r.request_id, r.basis, r.pii_hash);
      else
        h := encode(sha256(convert_to(concat_ws(chr(31), scope_name, r.chain_n::text, prev, r.at_ms::text, coalesce(r.actor_id::text, ''),
          r.actor, r.action, r.target, r.cat, r.space, r.ip, coalesce(r.request_id, ''), coalesce(r.basis, '')), 'UTF8')), 'hex');
      end if;
    end if;
    if r.chain_n <> last_n + 1 then bad := last_n + 1; why := 'gap'; exit; end if;
    if r.prev_hash is distinct from prev or r.hash is distinct from h then bad := r.chain_n; why := 'entry'; exit; end if;
    prev := r.hash; last_n := r.chain_n; last_h := r.hash; cnt := cnt + 1;
  end loop;
  if bad is null and cnt < p_max then
    reached := true; -- the newest entry: the head as audit_chain_status checks it
    select n, last_hash into hn, hh from public.audit_chain where scope = scope_name;
    if hn is null then
      if last_n > 0 then bad := 1; why := 'no-head'; end if;
    elsif hn > last_n then bad := last_n + 1; why := 'head-ahead';
    elsif hn < last_n then bad := hn + 1; why := 'head-behind';
    elsif hh is distinct from last_h then bad := last_n; why := 'head-hash';
    end if;
  end if;
  return jsonb_build_object('firstBad', bad, 'reason', why, 'n', last_n, 'hash', last_h, 'entries', cnt, 'done', reached and bad is null);
end $$;

-- Every chain and where its checks stand, the platform's first.
create or replace function public.audit_chain_check_due() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the scheduled jobs' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('scope', s.scope, 'companyRef', case when s.scope = 'platform' then 'platform' else coalesce(t.ref, s.scope) end,
        'tailAt', k.data -> 'tailAt', 'fullAt', k.data -> 'fullAt', 'fullOpen', coalesce(k.data ? 'full', false),
        'broken', k.data -> 'broken', 'acceptedAt', k.data -> 'acceptedAt') order by (s.scope <> 'platform'), s.scope)
      from (select c.scope from public.audit_chain c where c.n > 0
            union select r.id from public.platform_records r where r.kind = 'audit-chain-check' and r.deleted_ms is null) s
      left join public.tenants t on s.scope <> 'platform' and t.id::text = s.scope
      left join public.platform_records k on k.kind = 'audit-chain-check' and k.id = s.scope and k.deleted_ms is null
     where exists (select 1 from public.audit_chain c where c.scope = s.scope and c.n > 0) or t.status is distinct from 'Closed'), '[]'::jsonb);
end $$;

-- One step. The record: { tail: {n, hash}, tailAt, full: {n, hash} (a full pass that has not finished), fullAt, broken: {n, reason, at},
-- acceptedAt (when a broken record was last ended) }.
create or replace function public.audit_chain_check_step(p_scope text, p_full boolean, p_max integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare ms bigint := public.app_now_ms(); st jsonb; place jsonb; w jsonb; now_at jsonb; whole boolean; got text; tail_n bigint;
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the scheduled jobs' using errcode = '42501'; end if;
  if p_scope is null or length(p_scope) not between 1 and 64 or p_full is null or p_max is null or p_max not between 1 and 10000 then
    raise exception 'a step is a scope, a kind of pass and at most 10000 entries' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('selvara.audit_chain_check.' || p_scope)); -- two runs never move one place at once
  select data into st from public.platform_records where kind = 'audit-chain-check' and id = p_scope and deleted_ms is null;
  st := coalesce(st, '{}'::jsonb);
  if st ? 'broken' then -- until audit_chain_check_clear
    return jsonb_build_object('firstBad', st #> '{broken,n}', 'reason', st #> '{broken,reason}', 'entries', 0, 'done', false); end if;
  whole := p_full or not st ? 'tail'; -- a chain never verified starts with its first entry
  place := coalesce(case when whole then st -> 'full' else st -> 'tail' end, jsonb_build_object('n', 0, 'hash', repeat('0', 64)));
  w := public.audit_chain_walk(p_scope, (place ->> 'n')::bigint, place ->> 'hash', p_max);
  tail_n := coalesce((st #>> '{tail,n}')::bigint, 0);
  if whole and (w ->> 'done')::boolean and tail_n > 0 then -- the entry verified last is still there, with the hash it had
    select hash into got from public.audit_log where chain_n = tail_n and coalesce(tenant_id::text, 'platform') = p_scope;
    if got is distinct from st #>> '{tail,hash}' then
      w := w || jsonb_build_object('firstBad', tail_n, 'reason', case when got is null then 'missing' else 'hash-differs' end, 'done', false); end if;
  end if;
  if w -> 'firstBad' = 'null'::jsonb then
    now_at := jsonb_build_object('n', w -> 'n', 'hash', w -> 'hash');
    if not whole then st := st || jsonb_build_object('tail', now_at);
    elsif (w ->> 'done')::boolean then st := (st - 'full') || jsonb_build_object('tail', now_at, 'fullAt', ms);
    else st := st || jsonb_build_object('full', now_at); end if;
    if (w ->> 'done')::boolean then st := st || jsonb_build_object('tailAt', ms); end if;
  else
    st := st || jsonb_build_object('broken', jsonb_build_object('n', w -> 'firstBad', 'reason', w -> 'reason', 'at', ms));
  end if;
  insert into public.platform_records as r (kind, id, tenant_id, data, created_ms, updated_ms, updated_by) values ('audit-chain-check', p_scope, null, st, ms, ms, null)
    on conflict (kind, id) do update set data = excluded.data, version = r.version + 1, updated_ms = ms, updated_by = null;
  return jsonb_build_object('firstBad', w -> 'firstBad', 'reason', w -> 'reason', 'entries', w -> 'entries', 'done', w -> 'done');
end $$;

-- The lines of an earlier checkpoint that the chains no longer contain: [{ scope, companyRef, n, reason }], empty when all are there. Each is
-- recorded as broken (one recorded before keeps its record).
create or replace function public.audit_chain_check_anchors(heads jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare ms bigint := public.app_now_ms(); h jsonb; s text; a jsonb; t record; gone jsonb := '[]'::jsonb;
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the scheduled jobs' using errcode = '42501'; end if;
  if heads is null or jsonb_typeof(heads) <> 'array' or jsonb_array_length(heads) > 10000 then
    raise exception 'a checkpoint''s heads are a list of at most 10000 lines' using errcode = '22023'; end if;
  for h in select value from jsonb_array_elements(heads) loop
    if jsonb_typeof(h) <> 'object' or jsonb_typeof(h -> 'scope') <> 'string' or jsonb_typeof(h -> 'n') <> 'number' or jsonb_typeof(h -> 'hash') <> 'string'
      or length(h ->> 'scope') not between 1 and 64 or (h ->> 'n') !~ '^[0-9]{1,15}$' then
      raise exception 'each line is a scope, an entry number and a hash' using errcode = '22023'; end if;
    s := h ->> 'scope';
    select x.ref, x.status into t from public.tenants x where s <> 'platform' and x.id::text = s;
    -- a company closed and deleted at the end of its contract has no chain any more (0022)
    if t.status = 'Closed' and not exists (select 1 from public.audit_chain c where c.scope = s) then continue; end if;
    a := public.audit_anchor_status(s, (h ->> 'n')::bigint, h ->> 'hash');
    if not (a ->> 'contained')::boolean then
      gone := gone || jsonb_build_object('scope', s, 'companyRef', case when s = 'platform' then s else coalesce(t.ref, s) end, 'n', h -> 'n', 'reason', a -> 'reason');
      insert into public.platform_records as r (kind, id, tenant_id, data, created_ms, updated_ms, updated_by) values ('audit-chain-check', s, null,
          jsonb_build_object('broken', jsonb_build_object('n', h -> 'n', 'reason', 'checkpoint: ' || (a ->> 'reason'), 'at', ms)), ms, ms, null)
        on conflict (kind, id) do update set data = r.data || excluded.data, version = r.version + 1, updated_ms = ms, updated_by = null where not (r.data ? 'broken');
    end if;
  end loop;
  return gone;
end $$;

-- Ends a broken record: true, or false when the chain has no broken record found at p_found_ms (ended, or found again, meanwhile).
create or replace function public.audit_chain_check_clear(p_scope text, p_found_ms bigint) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare ms bigint := public.app_now_ms(); st jsonb; hn bigint; hh text;
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('selvara.audit_chain_check.' || p_scope));
  select data into st from public.platform_records where kind = 'audit-chain-check' and id = p_scope and deleted_ms is null;
  if (st #>> '{broken,at}')::bigint is distinct from p_found_ms or p_found_ms is null then return false; end if;
  select n, last_hash into hn, hh from public.audit_chain where scope = p_scope;
  st := jsonb_build_object('acceptedAt', ms) || case when hn > 0 then jsonb_build_object('tail', jsonb_build_object('n', hn, 'hash', hh)) else '{}'::jsonb end;
  update public.platform_records set data = st, version = version + 1, updated_ms = ms, updated_by = public.app_user()
    where kind = 'audit-chain-check' and id = p_scope;
  return true;
end $$;

revoke all on function public.audit_chain_walk(text, bigint, text, integer), public.audit_chain_check_due(), public.audit_chain_check_step(text, boolean, integer),
  public.audit_chain_check_anchors(jsonb), public.audit_chain_check_clear(text, bigint) from public, anon, authenticated, service_role;
-- a repeated run also takes back a grant the application role should not have on the internal function
revoke all on function public.audit_chain_walk(text, bigint, text, integer) from selvara_app;
grant execute on function public.audit_chain_check_due(), public.audit_chain_check_step(text, boolean, integer), public.audit_chain_check_anchors(jsonb),
  public.audit_chain_check_clear(text, bigint) to selvara_app;

notify pgrst, 'reload schema';
